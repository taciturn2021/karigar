// Inline AI: the user is waiting on the screen, so these never retry beyond the fallback model and
// the callers treat any error as "no AI answer" (the UI then shows a picker).
import { readFile } from "node:fs/promises";
import type { Classification, ProblemInput } from "../problems/service";
import type { Extracted, OnboardProfile } from "../workers/service";
import { firstValid, type Gateway, type Question } from "./gateway";
import { decodeFields, jsonObject, minConfidence, transcribe } from "./urdu";

// tradeQuestions let the decision model pick the trade. They are phrased so they fit both a worker
// naming their own trade ("main plumber hoon") and a customer describing a problem ("nalka leak ho raha hai").
const tradeQuestions: Question[] = [
  { type: "predicate", name: "electrician", instructions: "Is this about electrical work: wiring, switches, sockets, lights, fans, breakers, UPS or power cuts in the house, or is the speaker an electrician?" },
  { type: "predicate", name: "plumber", instructions: "Is this about plumbing: water leaks, taps, pipes, drains, toilets, water tanks, motors/pumps or geysers, or is the speaker a plumber?" },
  { type: "predicate", name: "ac_technician", instructions: "Is this about an air conditioner: AC not cooling, gas refill, AC service, installation or AC noise/leak, or is the speaker an AC technician?" },
  { type: "predicate", name: "carpenter", instructions: "Is this about woodwork: doors, locks and hinges, cupboards, furniture, beds, windows frames or wooden fittings, or is the speaker a carpenter?" },
  { type: "predicate", name: "mechanic", instructions: "Is this about a car or motorbike: engine, battery, brakes, tyres, oil change or a vehicle that will not start, or is the speaker a vehicle mechanic?" },
];

// TradePick is the most likely trade and its probability (trade null when none is trusted), or the error.
type TradePick = { trade: string | null; p: number; err: unknown };

// pickTrade never throws: a failed decision comes back in err with p = 0.
async function pickTrade(g: Gateway, text: string): Promise<TradePick> {
  let probs: Record<string, number>;
  try {
    probs = await g.decide(text, tradeQuestions);
  } catch (err) {
    return { trade: null, p: 0, err };
  }
  let best: string | null = null;
  let bestP = 0;
  for (const q of tradeQuestions) {
    const p = probs[q.name] ?? 0;
    if (p > bestP) [best, bestP] = [q.name, p];
  }
  return { trade: best, p: best === null ? 0 : bestP, err: null };
}

const extractPrompt = `A Pakistani tradesperson is setting up their profile by voice. You get the question they were asked and the transcript of their spoken answer (Urdu script, Roman Urdu or English).
Answer ONLY JSON with these keys, using null for anything they did not say:
{"name": string|null, "trade": "electrician"|"plumber"|"ac_technician"|"carpenter"|"mechanic"|null, "skills": [string], "area": string|null, "years_exp": integer|null}
- name: their name in Latin letters, e.g. "Muhammad Akram".
- skills: short lowercase English words for the kinds of work they mention, e.g. ["wiring","ups"]; [] if none.
- area: where they work in Latin letters. Islamabad sectors are a letter and a number, often spoken as words and transcribed joined or split: جی ٹین / جیٹین / G ten = "G-10", ایف سکس = "F-6", آئی ایٹ = "I-8", ای الیون = "E-11", جی نائن ٹو = "G-9/2". Always write them as "G-10". Other places as people say them: "Saddar", "Satellite Town", "Blue Area", "Bahria Town".
- years_exp: whole years of experience; number words count (das saal = 10, پندرہ سال = 15).
The answer may contain more than the question asked for: fill everything they said. Do not guess.`;

const extractFields = { name: "string", trade: "string", skills: "strings", area: "string", years_exp: "int" } as const;

// extract reads one spoken onboarding answer. field is the question asked: name, trade, area or
// years_exp. For the trade, the decision model's probability is the confidence the UI uses.
// Throws when the answer could not be read; the onboarding route then returns an empty answer.
export async function extract(g: Gateway, audioPath: string, field: string): Promise<Extracted> {
  const transcript = await transcribe(g, audioPath);
  const out: Extracted = { profile: {}, confidence: 0, transcript };
  if (transcript === "") return out;

  // The decision model decides the trade. On the trade question it runs alongside the extraction;
  // on the other questions it runs only when the LLM heard a trade, so a name, area or years answer
  // costs no decision call.
  const tradeAsked = field === "trade" ? pickTrade(g, transcript) : null;

  let llmErr: unknown = null;
  let ex: Record<keyof typeof extractFields, unknown> | null = null;
  try {
    const raw = await g.llm(extractPrompt, `Question: ${field}\nAnswer: ${transcript}`, (t) => decodeFields(jsonObject(t), extractFields) !== null);
    ex = decodeFields(jsonObject(raw), extractFields);
  } catch (err) {
    llmErr = err;
  }
  const exTrade = (ex?.trade as string | null) ?? null;
  const profile: OnboardProfile = {};
  if (ex?.name != null) profile.name = ex.name as string;
  if (ex?.area != null) profile.area = ex.area as string;
  if (ex?.skills != null) profile.skills = ex.skills as string[];
  if (ex?.years_exp != null) profile.years_exp = ex.years_exp as number;
  out.profile = profile;

  let tr: TradePick = { trade: null, p: 0, err: null };
  if (tradeAsked) tr = await tradeAsked;
  else if (exTrade !== null) tr = await pickTrade(g, transcript);

  if (tr.err === null && tr.trade !== null && tr.p >= minConfidence) {
    profile.trade = tr.trade;
    out.confidence = tr.p;
  } else if (field === "trade") {
    // The decision model is unsure or failed: pass the LLM's guess with a low confidence so the UI
    // shows the picker with it preselected.
    if (exTrade !== null) profile.trade = exTrade;
    out.confidence = tr.p;
  }
  if (field !== "trade") out.confidence = answered(field, profile) ? 0.9 : 0;

  if (llmErr !== null && field !== "trade") throw new Error("extract", { cause: llmErr });
  if (llmErr !== null && tr.err !== null) throw new AggregateError([llmErr, tr.err], "extract and trade failed");
  return out;
}

function answered(field: string, p: OnboardProfile): boolean {
  if (field === "name") return p.name !== undefined;
  if (field === "area") return p.area !== undefined;
  if (field === "years_exp") return p.years_exp !== undefined;
  return false;
}

const classifyPrompt = `A customer in Islamabad/Rawalpindi describes a problem at home or with their vehicle, by text, voice transcript and/or photo. Text may be Urdu script, Roman Urdu or English.
Answer ONLY JSON: {"trade": "electrician"|"plumber"|"ac_technician"|"carpenter"|"mechanic"|null, "urgency": "now"|"today"|"flexible", "description": string}
- urgency: "now" for emergencies or words like abhi / foran / jaldi / urgent; "today" for aaj / later today; "flexible" when they say any time / kal / this week; "now" if unclear.
- description: one short plain-English sentence of the problem a worker can act on (under 120 characters), e.g. "Kitchen sink pipe leaking under the cabinet." Mention only what the customer said or the photo shows.
- trade: null if it is not one of these trades or you cannot tell.`;

const classifyFields = { trade: "string", urgency: "string", description: "string" } as const;

// imageType sniffs the photo formats uploads allow (and GIF), like Go's http.DetectContentType.
function imageType(b: Buffer): string {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from("\x89PNG\r\n\x1a\n", "latin1"))) return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 14).toString("latin1") === "WEBPVP") return "image/webp";
  if (/^GIF8[79]a/.test(b.subarray(0, 6).toString("latin1"))) return "image/gif";
  return "application/octet-stream";
}

// classify turns a customer's problem into trade, urgency and a clean description. The decision
// model decides the trade from the customer's words plus the description; the LLM's own trade is
// only used (with a low confidence, so the UI asks) when the decision model cannot answer.
export async function classify(g: Gateway, inp: ProblemInput): Promise<Classification> {
  let text = inp.text.trim();
  if (inp.audioPath !== "") {
    let spoken = "";
    try {
      spoken = await transcribe(g, inp.audioPath);
    } catch (err) {
      if (text === "" && inp.photoPath === "") throw err;
    }
    text = (text + "\n" + spoken).trim();
  }
  let image = "";
  if (inp.photoPath !== "") {
    const b = await readFile(inp.photoPath).catch(() => null);
    if (b) image = `data:${imageType(b)};base64,${b.toString("base64")}`;
  }
  if (text === "" && image === "") return { trade: null, tradeConfidence: 0, urgency: "now", description: "" };

  const user = text === "" ? "The customer sent only a photo." : "Customer's words: " + text;
  let llmErr: unknown = null;
  let c: Record<keyof typeof classifyFields, unknown> | null = null;
  try {
    const raw = await firstValid(
      [g.cfg.llm, g.cfg.llmFallback],
      (m) => g.chat(m, classifyPrompt, user, image),
      (t) => decodeFields(jsonObject(t), classifyFields) !== null,
    );
    c = decodeFields(jsonObject(raw), classifyFields);
  } catch (err) {
    llmErr = err;
  }
  const description = (c?.description as string | null) ?? "";
  const out: Classification = { trade: null, tradeConfidence: 0, urgency: (c?.urgency as string | null) ?? "", description: description.trim() };
  const llmTrade = (c?.trade as string | null) ?? null;

  const tr = await pickTrade(g, (text + "\n" + description).trim());
  if (tr.err === null && tr.trade !== null && tr.p >= minConfidence) {
    out.trade = tr.trade;
    out.tradeConfidence = tr.p;
  } else if (llmTrade !== null) {
    out.trade = llmTrade;
    out.tradeConfidence = Math.min(tr.p, 0.5);
  }
  if (llmErr !== null && tr.err !== null) throw new AggregateError([llmErr, tr.err], "classify and trade failed");
  return out;
}
