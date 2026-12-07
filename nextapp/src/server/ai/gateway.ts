// The only caller of Vercel AI Gateway: plain HTTPS requests with fetch, the same endpoints,
// headers and bodies as the Go client. Every step has a fallback model.
import { createHash } from "node:crypto";
import type { Redis } from "ioredis";

export type GatewayConfig = {
  key: string;
  baseURL?: string; // default https://ai-gateway.vercel.sh; tests point it at a fake
  stt: string;
  sttFallback: string;
  llm: string;
  llmFallback: string;
  jev: string;
  jevFallback: string;
  tts: string;
  ttsFallback: string;
  cache?: Redis | null; // AI results keyed by a hash of the input
  dailyCap?: number; // gateway calls allowed per day across all users; 0 = no cap (needs cache)
};

function env(key: string, fallback: string): string {
  return process.env[key] || fallback;
}

// gatewayFromEnv reads the model names compose passes in. The defaults are the tested choices.
// The decision and speech fallbacks have no env var, so they are fixed here.
export function gatewayFromEnv(cache: Redis | null): Gateway {
  const cap = Number.parseInt(process.env.AI_DAILY_CAP ?? "", 10);
  return new Gateway({
    key: process.env.AI_GATEWAY_API_KEY ?? "",
    stt: env("STT_MODEL", "microsoft/mai-transcribe-2"),
    sttFallback: env("STT_FALLBACK_MODEL", "google/gemini-3.5-transcribe"),
    llm: env("LLM_MODEL", "anthropic/claude-haiku-5.5"),
    llmFallback: env("LLM_FALLBACK_MODEL", "openai/gpt-6-luna"),
    jev: env("JEV_MODEL", "typesafe-ai/jev"),
    jevFallback: "openai/gpt-6-luna-decisions",
    tts: env("TTS_MODEL", "elevenlabs/eleven-v4"),
    ttsFallback: "google/gemini-3.8-flash-tts",
    cache,
    dailyCap: Number.isNaN(cap) ? 3000 : cap,
  });
}

// errBudget means today's gateway call budget is used up. Inline AI then returns nothing (the UI
// shows pickers) and queue tasks are dropped instead of retried.
export const errBudget = new Error("daily AI budget used up");

// isBudget reports whether err is errBudget or carries it (as a cause or inside an AggregateError).
export function isBudget(err: unknown): boolean {
  if (err === errBudget) return true;
  if (err instanceof AggregateError && err.errors.some(isBudget)) return true;
  return err instanceof Error && err.cause !== undefined && isBudget(err.cause);
}

// errInvalid marks a model answer that failed validation, so the next model is tried.
export const errInvalid = new Error("invalid model output");

// callTimeoutMs is per AI call.
const callTimeoutMs = 15_000;

// The day in Pakistan time (UTC+5, no daylight saving), e.g. "2026-12-07".
export const pktDay = () => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);

const sha256 = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");

// goJSON is JSON.stringify with Go's HTML escaping (<, >, & and the line separators as \u escapes),
// so text built from JSON (the job brief input, cache keys) is the same as the Go backend's.
export const goJSON = (v: unknown) =>
  JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

// firstValid tries each model in order and returns the first answer that passes valid. An error
// or an invalid answer moves on to the next model, which doubles as the one retry.
export async function firstValid<T>(models: string[], attempt: (model: string) => Promise<T>, valid: (v: T) => boolean): Promise<T> {
  const errs: Error[] = [];
  for (const m of models) {
    try {
      const v = await attempt(m);
      if (valid(v)) return v;
      errs.push(new Error(`${m}: ${errInvalid.message}`, { cause: errInvalid }));
    } catch (err) {
      errs.push(new Error(`${m}: ${err instanceof Error ? err.message : String(err)}`, { cause: err }));
    }
  }
  throw new AggregateError(errs, errs.map((e) => e.message).join("\n"));
}

// A yes/no question for the decision model.
export type Question = { type: string; name: string; instructions: string };

const v4Headers = (kind: string, model: string): Record<string, string> => ({
  "ai-gateway-protocol-version": "0.0.1",
  [`ai-${kind}-model-specification-version`]: "4",
  "ai-model-id": model,
});

type ChatOut = { choices?: { message?: { content?: unknown } }[] };

// chatText is the first choice's text, or errInvalid when there is none.
function chatText(out: ChatOut): string {
  const c = out.choices?.[0];
  if (!c) throw errInvalid;
  return typeof c.message?.content === "string" ? c.message.content.trim() : "";
}

export class Gateway {
  readonly cfg: Required<GatewayConfig>;

  constructor(cfg: GatewayConfig) {
    this.cfg = { baseURL: "https://ai-gateway.vercel.sh", cache: null, dailyCap: 0, ...cfg };
  }

  // spend counts one gateway call against today's budget (Pakistan time). Redis errors allow the call.
  private async spend(): Promise<void> {
    const { cache, dailyCap } = this.cfg;
    if (!cache || dailyCap <= 0) return;
    const k = "ai:budget:" + pktDay();
    let n: number;
    try {
      n = await cache.incr(k);
      if (n === 1) await cache.expire(k, 48 * 3600).catch(() => {});
    } catch {
      return;
    }
    if (n > dailyCap) throw errBudget;
  }

  // post sends one JSON request to the gateway and returns the decoded JSON answer.
  private async post(path: string, headers: Record<string, string>, body: unknown): Promise<any> {
    await this.spend();
    const resp = await fetch(this.cfg.baseURL + path, {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer " + this.cfg.key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(callTimeoutMs),
    });
    const raw = await resp.text();
    if (resp.status !== 200) throw new Error(`gateway ${path}: HTTP ${resp.status}: ${raw.slice(0, 300)}`);
    return JSON.parse(raw);
  }

  // cached returns the stored result for key, or runs fn and stores what it returns for 24 h.
  // Redis problems never fail a call.
  private async cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const k = "ai:" + sha256(key);
    const cache = this.cfg.cache;
    if (cache) {
      try {
        const s = await cache.get(k);
        if (s !== null) return JSON.parse(s) as T;
      } catch {
        // a miss
      }
    }
    const v = await fn();
    if (cache) await cache.set(k, JSON.stringify(v), "EX", 24 * 3600).catch(() => {});
    return v;
  }

  // transcribeWith sends audio to one speech-to-text model.
  async transcribeWith(model: string, audio: Uint8Array, mediaType: string): Promise<string> {
    const body: Record<string, unknown> = { audio: Buffer.from(audio).toString("base64"), mediaType };
    if (model.startsWith("microsoft/")) {
      // Without the locale, MAI sometimes writes Urdu speech in Hindi (Devanagari) script.
      body.providerOptions = { azure: { locales: ["ur-PK"] } };
    }
    return this.cached(`stt|${model}|${sha256(audio)}`, async () => {
      const out = await this.post("/v4/ai/transcription-model", v4Headers("transcription", model), body);
      return typeof out?.text === "string" ? out.text.trim() : "";
    });
  }

  // chat runs one LLM call through the OpenAI-compatible endpoint, with an optional image (a data:
  // URL). Thinking is off: with it on, Haiku spent the whole token budget thinking and returned empty text.
  chat(model: string, system: string, user: string, image = ""): Promise<string> {
    if (image === "") {
      return this.cached(`llm|${model}|${system}|${user}`, async () =>
        chatText(
          await this.post("/v1/chat/completions", {}, {
            max_tokens: 400,
            messages: [
              { content: system, role: "system" },
              { content: user, role: "user" },
            ],
            model,
            reasoning: { enabled: false },
          }),
        ),
      );
    }
    return this.cached(`llm-img|${model}|${system}|${user}|${image}`, async () =>
      chatText(
        await this.post("/v1/chat/completions", {}, {
          max_tokens: 400,
          messages: [
            { content: system, role: "system" },
            {
              content: [
                { text: user, type: "text" },
                { image_url: { url: image }, type: "image_url" },
              ],
              role: "user",
            },
          ],
          model,
          reasoning: { enabled: false },
        }),
      ),
    );
  }

  // llm runs the prompt on the main model, then the fallback, keeping the first answer that passes valid.
  llm(system: string, user: string, valid: (t: string) => boolean, image = ""): Promise<string> {
    return firstValid([this.cfg.llm, this.cfg.llmFallback], (m) => this.chat(m, system, user, image), valid);
  }

  // decide asks yes/no questions and returns the probability of "yes" per question name. A refused
  // question is missing from the result, which reads as 0 (not trusted).
  decide(input: string, qs: Question[]): Promise<Record<string, number>> {
    const qb = goJSON(qs);
    return firstValid(
      [this.cfg.jev, this.cfg.jevFallback],
      (model) =>
        this.cached(`jev|${model}|${qb}|${input}`, async () => {
          const out = await this.post("/v1/decisions", {}, { input, model, questions: qs });
          const p: Record<string, number> = {};
          for (const a of Array.isArray(out?.answers) ? out.answers : []) {
            if (typeof a?.name === "string" && typeof a.probability === "number") p[a.name] = a.probability;
          }
          return p;
        }),
      () => true,
    );
  }

  // speak runs text-to-speech and returns the audio with its file extension.
  async speak(text: string): Promise<{ audio: Buffer; ext: string }> {
    const b64 = await firstValid(
      [this.cfg.tts, this.cfg.ttsFallback],
      (model) =>
        this.cached(`tts|${model}|${text}`, async () => {
          const out = await this.post("/v4/ai/speech-model", v4Headers("speech", model), { language: "ur", outputFormat: "mp3", text });
          return typeof out?.audio === "string" ? out.audio : "";
        }),
      (s) => Buffer.from(s, "base64").length > 0,
    );
    const audio = Buffer.from(b64, "base64");
    // Gemini returns WAV even when MP3 is requested.
    const head = audio.subarray(0, 4).toString("latin1");
    if (head === "RIFF") return { audio, ext: ".wav" };
    if (head === "OggS") return { audio, ext: ".ogg" };
    return { audio, ext: ".mp3" };
  }
}
