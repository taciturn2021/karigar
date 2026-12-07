// Onboarding extraction, problem classification, the daily budget and the live gateway test.
// Ported from the Go inline_test.go.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { testRedis } from "../testutil";
import { audioFile, chatReply, newTest, type Reply } from "./fakegateway";
import { errBudget, gatewayFromEnv, isBudget, pktDay } from "./gateway";
import { classify, extract } from "./inline";
import { hasPrice, jobBrief, minConfidence, price, reviewTags, speak, urduMessage } from "./urdu";

// inlineGateway answers speech-to-text with stt, the LLM with llm, and decisions with probs.
const inlineGateway =
  (stt: string, llm: string, probs: Record<string, number> = {}): Reply =>
  (p) => {
    switch (p) {
      case "/v4/ai/transcription-model":
        return [200, { text: stt }];
      case "/v1/chat/completions":
        return [200, chatReply(llm)];
      case "/v1/decisions":
        return [200, { answers: Object.entries(probs).map(([name, probability]) => ({ name, probability })) }];
    }
    return [404, null];
  };

describe("inline ai", () => {
  it("extract trade uses the decision confidence", async () => {
    const { g } = await newTest(
      inlineGateway(
        "میں اکرم ہوں، پلمبر کا کام کرتا ہوں",
        '```json\n{"name":"Akram","trade":"plumber","skills":["leaks"],"area":null,"years_exp":null}\n```',
        { plumber: 0.93, electrician: 0.1 },
      ),
    );
    const ex = await extract(g, audioFile(".wav"), "trade");
    expect(ex.profile.trade).toBe("plumber");
    expect(ex.confidence).toBe(0.93);
    expect(ex.profile.name, "other fields lost").toBe("Akram");
    expect(ex.profile.skills).toHaveLength(1);
    expect(ex.transcript).not.toBe("");
  });

  it("extract keeps an unsure trade guess with a low confidence", async () => {
    const { g } = await newTest(inlineGateway("میں کام کرتا ہوں", `{"trade":"carpenter"}`, { carpenter: 0.4 }));
    const ex = await extract(g, audioFile(".wav"), "trade");
    expect(ex.profile.trade).toBe("carpenter");
    expect(ex.confidence).toBeLessThan(minConfidence);
  });

  it("extract confidence for the other fields", async () => {
    const { g, calls } = await newTest(inlineGateway("دس سال", `{"years_exp":10}`));
    let ex = await extract(g, audioFile(".wav"), "years_exp");
    expect(ex.profile.years_exp).toBe(10);
    expect(ex.confidence).toBe(0.9);
    expect(ex.profile.trade).toBeUndefined();
    ex = await extract(g, audioFile(".wav"), "name"); // name not in the JSON
    expect(ex.confidence, "missing name should have confidence 0").toBe(0);
    expect(calls.some((c) => c._path === "/v1/decisions"), "decision model called for an answer that names no trade").toBe(false);
  });

  // A trade heard on another question ("Main Akram hoon, plumber") is still decided by the decision model.
  it("extract on another field asks for the trade only when one is heard", async () => {
    const { g } = await newTest(inlineGateway("میں اکرم ہوں، پلمبر", `{"name":"Akram","trade":"plumber"}`, { plumber: 0.9 }));
    const ex = await extract(g, audioFile(".wav"), "name");
    expect(ex.profile.trade).toBe("plumber");
    expect(ex.confidence).toBe(0.9);
  });

  it("extract skips the models on silence", async () => {
    const { g, calls } = await newTest(inlineGateway("", "{}"));
    const ex = await extract(g, audioFile(".wav"), "name");
    expect(ex.transcript).toBe("");
    for (const c of calls) expect(c._path, "unexpected call after an empty transcript").toBe("/v4/ai/transcription-model");
  });

  it("classify text and photo", async () => {
    const { g, calls } = await newTest(inlineGateway("", `{"trade":"plumber","urgency":"now","description":"Kitchen sink pipe leaking."}`, { plumber: 0.88 }));
    const photo = path.join(mkdtempSync(path.join(tmpdir(), "ai-")), "p.jpg");
    writeFileSync(photo, Buffer.from("\xff\xd8\xff\xe0fakejpeg", "latin1"));
    const c = await classify(g, { text: "sink se pani nikal raha hai, jaldi", audioPath: "", photoPath: photo });
    expect(c).toEqual({ trade: "plumber", tradeConfidence: 0.88, urgency: "now", description: "Kitchen sink pipe leaking." });
    const sawImage = calls.some((call) => call._path === "/v1/chat/completions" && JSON.stringify(call.messages).includes("data:image/jpeg;base64,"));
    expect(sawImage, "photo was not sent to the LLM").toBe(true);
  });

  it("classify falls back to the LLM trade with a low confidence", async () => {
    const { g } = await newTest((p) =>
      p === "/v1/decisions" ? [500, null] : [200, chatReply(`{"trade":"electrician","urgency":"today","description":"Fan not working."}`)],
    );
    const c = await classify(g, { text: "pankha nahi chal raha", audioPath: "", photoPath: "" });
    expect(c.trade).toBe("electrician");
    expect(c.tradeConfidence).toBeLessThan(minConfidence);
    expect(c.urgency).toBe("today");
  });

  it("classify with nothing sent", async () => {
    const { g, calls } = await newTest(inlineGateway("", ""));
    const c = await classify(g, { text: "", audioPath: "", photoPath: "" });
    expect(c.trade).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("daily budget", async () => {
    const rdb = await testRedis();
    const { g, calls } = await newTest(inlineGateway("", "ٹھیک ہے")); // valid on the first model: one call each
    g.cfg.cache = rdb;
    g.cfg.dailyCap = 2;
    await rdb.del("ai:budget:" + pktDay());
    for (const [i, text] of ["a", "b"].entries()) {
      const err = await urduMessage(g, text).then(() => null, (e: unknown) => e);
      expect(isBudget(err), `call ${i + 1} hit the budget`).toBe(false);
    }
    const n = calls.length;
    const err = await urduMessage(g, "c").then(() => null, (e: unknown) => e);
    expect(isBudget(err), `want ${errBudget.message}, got ${String(err)}`).toBe(true);
    expect(calls.length, "a call over budget still reached the gateway").toBe(n);
  });

  // The real models end to end: speech writes an Urdu answer, speech-to-text reads it back, then
  // extract and classify run on it. Run with: AI_LIVE=1 AI_GATEWAY_API_KEY=... scripts/test-local.sh src/server/ai/inline.test.ts -t live
  it.skipIf(!process.env.AI_LIVE || !process.env.AI_GATEWAY_API_KEY)("live gateway", { timeout: 180_000 }, async () => {
    const g = gatewayFromEnv(null);
    const { audio, ext } = await speak(g, "میرا نام محمد اکرم ہے، میں پلمبر ہوں اور جی ٹین میں دس سال سے کام کر رہا ہوں۔");
    const p = path.join(mkdtempSync(path.join(tmpdir(), "ai-")), "answer" + ext);
    writeFileSync(p, audio);
    console.log(`tts: ${audio.length} bytes ${ext}`);

    const settle = <T>(pr: Promise<T>) => pr.then((v) => [v, null] as const, (e: unknown) => [null, e] as const);
    const [ex, exErr] = await settle(extract(g, p, "trade"));
    console.log(`extract: transcript=${JSON.stringify(ex?.transcript)} profile=${JSON.stringify(ex?.profile)} conf=${ex?.confidence.toFixed(2)} err=${exErr}`);
    expect.soft(ex?.profile.trade, "expected plumber").toBe("plumber");

    const [c, cErr] = await settle(classify(g, { text: "AC bilkul thandi hawa nahi de raha, aaj hi koi aa jaye", audioPath: "", photoPath: "" }));
    console.log(`classify: ${JSON.stringify(c)} err=${cErr}`);
    expect.soft(c?.trade, "expected ac_technician").toBe("ac_technician");

    const [brief, bErr] = await settle(jobBrief(g, { trade: "plumber", urgency: "now", distanceKm: null, description: "Kitchen sink leak ho raha hai, G-10/2" }));
    console.log(`brief: ${JSON.stringify(brief)} err=${bErr}`);
    const [tags, tErr] = await settle(reviewTags(g, "Time pe aaya, kaam saaf kiya aur paise bhi theek liye"));
    console.log(`tags: ${JSON.stringify(tags)} err=${tErr}`);
    const [has, hErr] = await settle(hasPrice(g, "میں پندرہ سو روپے لوں گا"));
    const [value, pErr] = await settle(price(g, "میں پندرہ سو روپے لوں گا"));
    console.log(`price: has=${has} ${hErr} value=${value} ${pErr}`);
  });
});
