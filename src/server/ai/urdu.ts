// Speech and text helpers for workers who use the app by voice in Urdu.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { safeJSON, type Gateway, type Question } from "./gateway";

// minConfidence: below this a decision is not trusted (the UI falls back to a picker).
export const minConfidence = 0.6;

const mediaTypes: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".webm": "audio/webm",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
};

// transcribe turns an audio file into Urdu-script text. An empty string means nothing was said.
// MAI rejects webm, so a webm upload is transcribed by the fallback model.
export async function transcribe(g: Gateway, file: string): Promise<string> {
  const audio = await readFile(file);
  const mt = mediaTypes[path.extname(file).toLowerCase()] ?? "audio/wav";
  let text = "";
  let err: unknown = null;
  try {
    text = await g.transcribeWith(g.cfg.stt, audio, mt);
  } catch (e) {
    err = e;
  }
  if (err !== null || text === "") {
    try {
      text = await g.transcribeWith(g.cfg.sttFallback, audio, mt);
    } catch (altErr) {
      if (err !== null) throw new AggregateError([err, altErr], `stt: ${String(err)}; fallback: ${String(altErr)}`);
    }
  }
  if (hasDevanagari(text)) text = await toUrduScript(g, text);
  return pakistaniRupees(text);
}

// pakistaniRupees writes amounts the way people here do: the speech model sometimes puts the Indian
// rupee sign in front of a spoken price ("₹1500" -> "1500 روپے").
export const pakistaniRupees = (text: string) =>
  text.replace(/₹\s*(\d+(?:[.,]\d+)*)(?:\s*روپے)?/g, "$1 روپے").replaceAll("₹", "روپے");

const transliteratePrompt = `Rewrite this Hindustani text from Devanagari into Urdu (Perso-Arabic) script.
Same words, same meaning: do not translate, add or drop anything. Keep digits and Latin words as they are.
Output only the rewritten text.`;

// toUrduScript fixes a transcript that came back in Hindi script; on failure the original is kept.
async function toUrduScript(g: Gateway, text: string): Promise<string> {
  try {
    return await g.llm(transliteratePrompt, text, (t) => urduShare(t) >= 0.8);
  } catch {
    return text;
  }
}

// hasPrice reports whether a chat message states an amount of money (the decision model decides;
// the LLM only runs when it says yes).
export async function hasPrice(g: Gateway, text: string): Promise<boolean> {
  const p = await g.decide(text, [
    { type: "predicate", name: "has_price", instructions: "Does the speaker state a price or amount of money for the work?" },
  ]);
  return (p.has_price ?? 0) >= minConfidence;
}

const pricePrompt = `Extract the price from this chat message about a repair job. It may be Urdu script, Roman Urdu or English.
Answer ONLY JSON: {"price": <whole rupees as an integer>}, or {"price": null} if no amount is stated.
Number words count: پندرہ سو = 1500, ڈیڑھ ہزار = 1500, دو ہزار = 2000.`;

// price extracts the amount in rupees, or null when there is none or the model output is unusable.
export async function price(g: Gateway, text: string): Promise<number | null> {
  const out = await g.llm(pricePrompt, text, (t) => parsePrice(t).ok);
  return parsePrice(out).price;
}

// jsonObject cuts the first {...} out of a model answer (models sometimes add a code fence).
export function jsonObject(t: string): string {
  const i = t.indexOf("{");
  const j = t.lastIndexOf("}");
  return i >= 0 && j > i ? t.slice(i, j + 1) : t;
}

type FieldType = "string" | "int" | "strings";

// decodeFields parses a model answer strictly: the answer must be a
// JSON object (or null); each listed key may be missing or null, otherwise it must have its type.
// Returns the listed keys with null for missing ones, or null when the answer does not decode.
export function decodeFields<K extends string>(t: string, fields: Record<K, FieldType>): Record<K, unknown> | null {
  let v: unknown;
  try {
    v = JSON.parse(t);
  } catch {
    return null;
  }
  if (v !== null && (typeof v !== "object" || Array.isArray(v))) return null;
  const obj = (v ?? {}) as Record<string, unknown>;
  const out = {} as Record<K, unknown>;
  for (const [k, type] of Object.entries(fields) as [K, FieldType][]) {
    const x = obj[k] ?? null;
    const ok =
      x === null ||
      (type === "string" && typeof x === "string") ||
      (type === "int" && Number.isInteger(x)) ||
      (type === "strings" && Array.isArray(x) && x.every((s) => s === null || typeof s === "string"));
    if (!ok) return null;
    out[k] = type === "strings" && Array.isArray(x) ? x.map((s) => s ?? "") : x;
  }
  return out;
}

// parsePrice reads {"price": n|null}; ok is false for anything else or an implausible amount.
export function parsePrice(t: string): { price: number | null; ok: boolean } {
  const v = decodeFields(jsonObject(t), { price: "int" });
  if (!v) return { price: null, ok: false };
  const p = v.price as number | null;
  if (p !== null && (p <= 0 || p > 1_000_000)) return { price: null, ok: false };
  return { price: p, ok: true };
}

const messagePrompt = `You turn a customer's chat message into what a Pakistani trade worker with limited literacy will hear and read.
The input may be English, Roman Urdu (Urdu typed in Latin letters), Urdu script, or a mix.
Output ONLY the message in simple spoken Urdu, written in Urdu (Perso-Arabic) script. Never use Devanagari.
If the input is already Urdu script, return it unchanged except for spelling fixes.
Keep the meaning and the customer's politeness exactly (use آپ forms, e.g. "لیں گے" not "لو گے"). Do not add, drop or guess facts. At most 2 short sentences.
Write prices, times, house and street numbers as Western digits (1500 روپے، 5 بجے). Write trade words and place names the way people say them, in Urdu script (اے سی، وائرنگ، صدر), except Islamabad sector codes: keep them in Latin exactly as written (G-10, F-6, I-8/2), because in Urdu script "جی ٹین" is heard as "جی تین".
No greeting, no quotes, no explanation.`;

// urduMessage rewrites a typed customer message (Urdu, Roman Urdu or English) as short Urdu script for the worker.
export function urduMessage(g: Gateway, text: string): Promise<string> {
  return g.llm(messagePrompt, text, isUrdu);
}

const briefPrompt = `You write a very short new-job alert for a Pakistani trade worker with limited literacy. It is shown under a speaker button and read aloud.
Input is JSON: trade, urgency (now / today / flexible), distance_km (may be missing), days (working days, only present when more than 1), description (the customer's own words: English, Roman Urdu, Urdu script, or mixed).
Output ONLY 1 or 2 short sentences in simple spoken Urdu, written in Urdu (Perso-Arabic) script. Never use Devanagari.
Say what the work is, how far (whole kilometres; under 1 km say "قریب"; skip it if distance_km is missing), and when: now = ابھی، today = آج، flexible = جب آپ کو وقت ملے. If days is given, say how many days the work takes (for example "3 دن کا کام").
Trades: electrician الیکٹریشن، plumber پلمبر، ac_technician اے سی، carpenter کارپینٹر، mechanic مکینک.
Keep Islamabad sector codes in Latin exactly as written (G-10, F-6). Do not add facts the input does not give. Numbers as Western digits. No greeting, no quotes, no explanation.`;

// BriefInput is what the job alert is written from.
export type BriefInput = { trade: string; urgency: string; distanceKm: number | null; days: number; description: string };

// jobBrief writes the short Urdu alert the worker sees and hears for a new job.
export function jobBrief(g: Gateway, inp: BriefInput): Promise<string> {
  // Fixed key order (it is part of the cache key), distance_km left out when unknown and days for
  // a one-day job, so one-day briefs read as before.
  const input: Record<string, unknown> = { trade: inp.trade, urgency: inp.urgency };
  if (inp.distanceKm !== null) input.distance_km = inp.distanceKm;
  if (inp.days > 1) input.days = inp.days;
  input.description = inp.description;
  return g.llm(briefPrompt, safeJSON(input), isUrdu);
}

// speak turns Urdu text into audio; ext is the file extension to save it under.
export function speak(g: Gateway, text: string): Promise<{ audio: Buffer; ext: string }> {
  return g.speak(text);
}

// Review tags. abusive_or_spam hides the review, so honest complaints are explicitly excluded:
// without that line the decision model flagged "rude, came 2 hours late" as abusive (0.63).
const tagQuestions: Question[] = [
  { type: "predicate", name: "on_time", instructions: "Does the review say the worker arrived or finished on time?" },
  { type: "predicate", name: "fair_price", instructions: "Does the review say the price was fair or reasonable?" },
  { type: "predicate", name: "clean_work", instructions: "Does the review say the work was neat, clean or well done?" },
  { type: "predicate", name: "polite", instructions: "Does the review say the worker was polite or well-behaved?" },
  {
    type: "predicate",
    name: "abusive_or_spam",
    instructions:
      "Is the review abusive or spam: does it contain slurs, profanity, threats or sexual content, or is it unrelated to the job (ads, gibberish)? An honest complaint about the work, price, lateness or behaviour is NOT abusive, even if it is very negative.",
  },
];

// reviewTags returns the tags the decision model is confident about for a review text.
export async function reviewTags(g: Gateway, text: string): Promise<string[]> {
  const p = await g.decide(text, tagQuestions);
  return tagQuestions.filter((q) => (p[q.name] ?? 0) >= minConfidence).map((q) => q.name);
}

const trustPrompt = `You write the trust summary customers see on a tradesperson's profile.
Input: the worker's recent reviews, one per line as "<overall stars>/5 (quality <1-5>, punctuality <1-5>, price <1-5>): <text>". Price stars rate how fair the price was. Text may be Urdu script, Roman Urdu or English, or missing.
Output ONLY 1 or 2 short English sentences (under 200 characters) on what customers consistently say, e.g. "Punctual and tidy; most customers call the price fair."
Mention only what the reviews support. No names, no quotes, no star counts.`;

// trustSummary writes the profile summary from review lines ("4.7/5 (quality 5, punctuality 4, price 5): text").
export function trustSummary(g: Gateway, reviews: string[]): Promise<string> {
  return g.llm(trustPrompt, reviews.join("\n"), (t) => t !== "" && [...t].length <= 300);
}

// isUrdu accepts model output that is mostly Urdu script (Latin sector codes like G-10 are fine).
export const isUrdu = (t: string) => urduShare(t) >= 0.8 && !hasDevanagari(t);

// urduShare is the share of letters written in Arabic script.
export function urduShare(s: string): number {
  let letters = 0;
  let urdu = 0;
  for (const ch of s) {
    if (/\p{L}/u.test(ch)) {
      letters++;
      if (/\p{Script=Arabic}/u.test(ch)) urdu++;
    }
  }
  return letters === 0 ? 0 : urdu / letters;
}

export const hasDevanagari = (s: string) => /\p{Script=Devanagari}/u.test(s);
