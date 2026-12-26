// Gateway client and Urdu helpers against a fake gateway.
import { describe, expect, it } from "vitest";
import { audioFile, chatReply, newTest } from "./fakegateway";
import { hasPrice, isUrdu, jobBrief, pakistaniRupees, parsePrice, reviewTags, speak, transcribe, urduMessage } from "./urdu";

describe("ai", () => {
  it("transcribe sends the Urdu locale and falls back on webm", async () => {
    const { g, calls } = await newTest((_path, model, body) => {
      if (model === "microsoft/mai" && body.mediaType === "audio/webm") return [400, { error: "Bad Request" }]; // MAI rejects webm
      return [200, { text: " میرا نام اکرم ہے " + model }];
    });
    expect(await transcribe(g, audioFile(".wav"))).toBe("میرا نام اکرم ہے microsoft/mai");
    expect(JSON.stringify(calls[0].providerOptions), "MAI call must carry the ur-PK locale").toContain("ur-PK");

    expect(await transcribe(g, audioFile(".webm"))).toMatch(/google\/stt$/);
    expect(calls[2].providerOptions, "non-Microsoft models get no Azure options").toBeUndefined();
  });

  it("transcribe rewrites Hindi script to Urdu", async () => {
    const { g } = await newTest((path) => (path.includes("transcription") ? [200, { text: "आपका नाम क्या है?" }] : [200, chatReply("آپ کا نام کیا ہے؟")]));
    expect(await transcribe(g, audioFile(".wav"))).toBe("آپ کا نام کیا ہے؟");
  });

  it("transcribe fails only when both models fail", async () => {
    const { g } = await newTest(() => [500, {}]);
    await expect(transcribe(g, audioFile(".wav"))).rejects.toThrow();
  });

  it("urduMessage rejects non-Urdu and uses the fallback", async () => {
    const { g, calls } = await newTest((_path, model) =>
      model === "llm-main" ? [200, chatReply("AC theek karna hai")] /* Latin: invalid */ : [200, chatReply("اے سی ٹھیک کرنا ہے۔")],
    );
    expect(await urduMessage(g, "bhai AC theek karna hai")).toBe("اے سی ٹھیک کرنا ہے۔");
    expect(JSON.stringify(calls[0].reasoning), "thinking must be off").toBe(`{"enabled":false}`);
  });

  it("jobBrief sends days only for a job of more than one day", async () => {
    const { g, calls } = await newTest(() => [200, chatReply("نیا کام")]);
    const base = { trade: "carpenter", urgency: "today", distanceKm: null, description: "wardrobe" };
    await jobBrief(g, { ...base, days: 1 });
    await jobBrief(g, { ...base, days: 3 });
    const sent = calls.map((c) => c.messages.at(-1).content);
    expect(sent).toEqual([`{"trade":"carpenter","urgency":"today","description":"wardrobe"}`, `{"trade":"carpenter","urgency":"today","days":3,"description":"wardrobe"}`]);
  });

  it("urduMessage keeps sector codes", () => {
    expect(isUrdu("کام G-10 میں ہے، 2 کلومیٹر دور۔"), "a Latin sector code in Urdu text is valid output").toBe(true);
    expect(isUrdu("नया काम आया है"), "Devanagari is not Urdu").toBe(false);
  });

  it("pakistaniRupees replaces the Indian rupee sign", () => {
    expect(pakistaniRupees("میں یہ کام ₹1500 میں کر دوں گا۔")).toBe("میں یہ کام 1500 روپے میں کر دوں گا۔");
    expect(pakistaniRupees("₹ 1,500 روپے اور ₹200.")).toBe("1,500 روپے اور 200 روپے.");
    expect(pakistaniRupees("پندرہ سو روپے")).toBe("پندرہ سو روپے");
  });

  it("parsePrice", () => {
    const cases: [string, number | null | "invalid"][] = [
      [`{"price": 1500}`, 1500],
      ['```json\n{"price": 2000}\n```', 2000],
      [`{"price": null}`, null],
      [`{"price": -5}`, "invalid"],
      [`{"price": 50000000}`, "invalid"],
      [`about 1500 rupees`, "invalid"],
    ];
    for (const [inp, want] of cases) {
      const { price, ok } = parsePrice(inp);
      if (want === "invalid") expect(ok, inp).toBe(false);
      else expect({ price, ok }, inp).toEqual({ price: want, ok: true });
    }
  });

  it("hasPrice and reviewTags use the threshold", async () => {
    const { g } = await newTest(() => [
      200,
      {
        answers: [
          { name: "has_price", probability: 0.98 },
          { name: "on_time", probability: 0.95 },
          { name: "fair_price", probability: 0.59 },
          { name: "abusive_or_spam", probability: 0.09 },
          { type: "refusal", name: "polite" },
        ],
      },
    ]);
    expect(await hasPrice(g, "پندرہ سو روپے")).toBe(true);
    expect(await reviewTags(g, "وقت پر آیا"), "0.59 and a refusal must not count").toEqual(["on_time"]);
  });

  it("speak detects the format and falls back", async () => {
    const wav = Buffer.from("RIFF....WAVEfmt ").toString("base64");
    const { g, calls } = await newTest((_path, model) => (model === "tts-main" ? [500, {}] : [200, { audio: wav }]));
    const { audio, ext } = await speak(g, "نیا کام آیا ہے");
    expect(ext).toBe(".wav");
    expect(audio.length).toBeGreaterThan(0);
    expect(calls[0].language, "TTS must be asked for Urdu").toBe("ur");
  });
});
