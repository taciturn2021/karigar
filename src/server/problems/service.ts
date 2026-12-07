import { badRequest } from "../platform/errors";
import { parseMultipart, type Media } from "../platform/media";
import { clamp01, validTrade, type PriceRange } from "../workers/service";

// Problems: the customer describes a problem by voice, text or photo and gets back the trade,
// urgency and a price range. Nothing is stored except the uploaded files.

const maxTextRunes = 1000;

// ProblemInput is what the customer sent; paths are on-disk files for the AI to read ("" when absent).
export type ProblemInput = { text: string; audioPath: string; photoPath: string };

// Classification is the AI's reading of the problem.
export type Classification = { trade: string | null; tradeConfidence: number; urgency: string; description: string };
export type ClassifyFunc = (inp: ProblemInput) => Promise<Classification>;

export type Problem = {
  trade: string | null;
  trade_confidence: number;
  urgency: string;
  description: string;
  photo_url: string | null;
  price_range: PriceRange | null;
};

export type ProblemsDeps = {
  media: Media;
  classify: ClassifyFunc | null; // null: no AI
  priceRange: (trade: string) => Promise<PriceRange | null>;
};

const empty: Classification = { trade: null, tradeConfidence: 0, urgency: "", description: "" };

export class ProblemsService {
  constructor(private readonly d: ProblemsDeps) {}

  // describe runs inline (not queued): the customer is waiting on this screen. Low confidence
  // (< 0.6) is returned as is; the UI shows the trade picker.
  async describe(req: Request): Promise<Problem> {
    const form = await parseMultipart(req);
    const t = form.get("text");
    const text = (typeof t === "string" ? t : "").trim();
    if ([...text].length > maxTextRunes) throw badRequest("text is too long (max 1000 characters)");
    const audioUrl = await this.d.media.save(form, "audio", "audio");
    const photoUrl = await this.d.media.save(form, "photo", "photo");
    if (text === "" && audioUrl === "" && photoUrl === "") throw badRequest("describe the problem by voice, text or photo");

    const inp: ProblemInput = {
      text,
      audioPath: audioUrl && this.d.media.path(audioUrl),
      photoPath: photoUrl && this.d.media.path(photoUrl),
    };

    let c = empty;
    if (this.d.classify) {
      try {
        c = await this.d.classify(inp);
      } catch (err) {
        console.error("problems: classify failed, continuing with empty classification:", err);
        c = empty;
      }
    }

    const p: Problem = { trade: null, trade_confidence: 0, urgency: c.urgency, description: c.description.trim(), photo_url: null, price_range: null };
    if (c.trade !== null && validTrade(c.trade)) {
      p.trade = c.trade;
      p.trade_confidence = clamp01(c.tradeConfidence);
    }
    if (!["now", "today", "flexible"].includes(p.urgency)) p.urgency = "now";
    if (p.description === "") p.description = text;
    if (photoUrl !== "") p.photo_url = photoUrl;
    if (p.trade !== null) {
      try {
        p.price_range = await this.d.priceRange(p.trade);
      } catch (err) {
        console.error(`problems: price range for ${p.trade} failed:`, err);
        p.price_range = null;
      }
    }
    return p;
  }
}
