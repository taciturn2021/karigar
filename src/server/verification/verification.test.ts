import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type pg from "pg";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { code, testDb } from "../testutil";
import { cnicDigits, cnicKeys, cnicLookup, decryptCnic, encryptCnic, formatCnic, maskCnic, photoType, usesDevKey } from "./cnic";
import { maxPhoto, VerificationService } from "./service";

// Identity checks: the CNIC helpers without a database, then the service on a real Postgres schema
// with temporary media and private folders. The route-level rules (admin only, rate limit, what
// customers see) are in app.test.ts.

const key = randomBytes(32).toString("base64");
const keys = cnicKeys({ cnicKey: key, authDev: false })!;
const CNIC = "3520212345671";

const jpeg = (extra = 64) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(extra)]);
const png = () => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(32)]);
const webp = () => Uint8Array.from([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBPVP8 "), ...randomBytes(16)]);

describe("CNIC helpers", () => {
  it("reads 13 digits with or without dashes and spaces", () => {
    for (const ok of ["3520212345671", "35202-1234567-1", " 35202 1234567 1 "]) expect(cnicDigits(ok)).toBe(CNIC);
    for (const bad of ["", "352021234567", "35202123456712", "35202-123456a-1", "۳۵۲۰۲۱۲۳۴۵۶۷۱", "35202_1234567_1"]) expect(cnicDigits(bad)).toBeNull();
    expect(formatCnic(CNIC)).toBe("35202-1234567-1");
  });

  it("the masked number shows the last four digits only", () => {
    const m = maskCnic(CNIC.slice(-4));
    expect(m).toBe("*****-****567-1");
    expect(m.replace(/\D/g, "")).toBe(CNIC.slice(-4));
  });

  // Security 1: AES-256-GCM with a random 12-byte IV per value and the auth tag stored.
  it("encrypts with a fresh IV each time and refuses altered bytes or another key", () => {
    const a = encryptCnic(keys, CNIC);
    const b = encryptCnic(keys, CNIC);
    expect(a.length).toBe(12 + 16 + 13);
    expect(a.subarray(0, 12).equals(b.subarray(0, 12))).toBe(false);
    expect(a.equals(b)).toBe(false);
    expect(a.toString("latin1")).not.toContain(CNIC);
    expect(decryptCnic(keys, a)).toBe(CNIC);
    const altered = Buffer.from(a);
    altered[30] ^= 1;
    expect(() => decryptCnic(keys, altered)).toThrow();
    const other = cnicKeys({ cnicKey: randomBytes(32).toString("base64"), authDev: false })!;
    expect(() => decryptCnic(other, a)).toThrow();
  });

  // Security 2 and 3: the lookup key is not the encryption key; no key outside dev mode.
  it("derives separate keys, and has no built-in key outside dev mode", () => {
    expect(keys.enc.equals(keys.mac)).toBe(false);
    expect(cnicLookup(keys, CNIC).equals(cnicLookup(keys, CNIC))).toBe(true);
    expect(cnicLookup(keys, CNIC).equals(cnicLookup(keys, "3520212345672"))).toBe(false);
    for (const bad of ["", "short", randomBytes(16).toString("base64"), randomBytes(33).toString("base64"), "!".repeat(44)]) {
      expect(cnicKeys({ cnicKey: bad, authDev: false }), bad).toBeNull();
    }
    // Dev mode: the fixed key only when none is set; a malformed one still turns checks off.
    const dev = cnicKeys({ cnicKey: "", authDev: true })!;
    expect(dev.enc.equals(keys.enc)).toBe(false);
    expect(usesDevKey({ cnicKey: "", authDev: true })).toBe(true);
    expect(usesDevKey({ cnicKey: key, authDev: true })).toBe(false);
    expect(cnicKeys({ cnicKey: "short", authDev: true })).toBeNull();
  });

  it("knows a photo by its content, not its name", () => {
    expect(photoType(jpeg())).toBe("image/jpeg");
    expect(photoType(png())).toBe("image/png");
    expect(photoType(webp())).toBe("image/webp");
    for (const bad of [Buffer.from("<svg onload=alert(1)>"), Buffer.from("GIF89a...."), Buffer.from("RIFF0000WAVE"), new Uint8Array()]) expect(photoType(bad)).toBeNull();
  });
});

// --- The service, on a real database ---

async function newEnv(opts: { key?: string | null; inMedia?: boolean } = {}) {
  const db = await testDb();
  const mediaDir = mkdtempSync(path.join(tmpdir(), "karigar-media-"));
  const privateDir = opts.inMedia ? path.join(mediaDir, "private") : mkdtempSync(path.join(tmpdir(), "karigar-private-"));
  const k = opts.key === undefined ? key : opts.key;
  const workers = new Set<number>();
  const svc = new VerificationService({
    db,
    mediaDir,
    privateDir,
    keys: () => cnicKeys({ cnicKey: k ?? "", authDev: false }),
    cards: async (ids) => new Map(ids.filter((i) => workers.has(i)).map((i) => [i, { name: `Worker ${i}`, trade: "plumber", area: "G-10" }])),
  });
  let n = 0;
  const user = async (role: string) =>
    (await db.query<{ id: number }>("INSERT INTO users (firebase_uid, role) VALUES ($1, $2) RETURNING id", [`u-${++n}-${Math.random()}`, role])).rows[0].id;
  const worker = async () => {
    const id = await user("worker");
    await db.query("INSERT INTO worker_profiles (user_id, trade, lat, lng) VALUES ($1, 'plumber', 33.68, 73.01)", [id]);
    workers.add(id);
    return id;
  };
  const files = () => (existsSync(path.join(privateDir, "cnic")) ? readdirSync(path.join(privateDir, "cnic")) : []);
  return { db, svc, user, worker, files, mediaDir, privateDir };
}

function submitReq(cnic: string | null, photo: Uint8Array | null = jpeg(), name = "card.jpg") {
  const fd = new FormData();
  if (cnic !== null) fd.append("cnic", cnic);
  if (photo) fd.append("photo", new Blob([Buffer.from(photo)]), name);
  return new Request("http://x/api/workers/me/verification", { method: "POST", body: fd });
}

const rowOf = async (db: pg.Pool, id: number) => (await db.query("SELECT * FROM identity_checks WHERE worker_id = $1", [id])).rows[0];

// Collects everything written to the console during the test, to check the number never appears.
function captureLogs() {
  const lines: string[] = [];
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
  }
  onTestFinished(() => void vi.restoreAllMocks());
  return lines;
}

describe("VerificationService", () => {
  it("not submitted, waiting, not accepted, resubmitted, verified", async () => {
    const { db, svc, worker, user } = await newEnv();
    const w = await worker();
    const admin = await user("customer");
    expect(await svc.own(w)).toEqual({ available: true, status: "none", cnic_masked: null, reason: null, submitted_at: null, decided_at: null });

    let own = await svc.submit(w, submitReq("35202-1234567-1"));
    expect(own).toMatchObject({ status: "pending", cnic_masked: "*****-****567-1", reason: null, decided_at: null });
    expect(own.submitted_at).toMatch(/^\d{4}-/);
    expect(await svc.pending()).toEqual([{ worker_id: w, name: `Worker ${w}`, trade: "plumber", area: "G-10", submitted_at: own.submitted_at }]);
    // Waiting: no second submission.
    expect(await code(svc.submit(w, submitReq(CNIC)))).toBe("already_submitted");

    // Not accepted needs one of the preset reasons.
    expect(await code(svc.decide(w, admin, "rejected", null))).toBe("bad_request");
    expect(await code(svc.decide(w, admin, "rejected", "looks odd"))).toBe("bad_request");
    expect(await code(svc.decide(w, admin, "maybe", null))).toBe("bad_request");
    const rejected = await svc.decide(w, admin, "rejected", "photo_unclear");
    expect(rejected).toMatchObject({ status: "rejected", reason: "photo_unclear" });
    own = await svc.own(w);
    expect(own).toMatchObject({ status: "rejected", reason: "photo_unclear", cnic_masked: "*****-****567-1" });
    expect(own.decided_at).not.toBeNull();
    expect(await svc.pending()).toEqual([]);
    // Who decided and when is recorded.
    expect(await rowOf(db, w)).toMatchObject({ decided_by: admin, cnic_lookup: null });

    // Security 6: a decision on something that is not waiting is refused.
    expect(await code(svc.decide(w, admin, "verified", null))).toBe("not_pending");
    expect(await code(svc.decide(999999, admin, "verified", null))).toBe("not_found");

    // Submit again after not accepted, then verified: the decision clears the old reason.
    own = await svc.submit(w, submitReq("3520212345679"));
    expect(own).toMatchObject({ status: "pending", reason: null, decided_at: null, cnic_masked: "*****-****567-9" });
    const view = await svc.decide(w, admin, "verified", null);
    expect(view).toMatchObject({ status: "verified", reason: null, cnic: "35202-1234567-9", has_photo: true });
    expect(await svc.verified([w, admin])).toEqual(new Set([w]));
    // A verified worker cannot resubmit or change it.
    expect(await code(svc.submit(w, submitReq("3520212345670")))).toBe("already_verified");
    expect((await svc.own(w)).cnic_masked).toBe("*****-****567-9");
  });

  // Security 1: only the ciphertext and the last four digits are stored.
  it("stores the number encrypted, with the last four digits in clear", async () => {
    const { db, svc, worker } = await newEnv();
    const w = await worker();
    await svc.submit(w, submitReq(CNIC));
    const r = await rowOf(db, w);
    expect(r.cnic_last4).toBe("5671");
    expect(Buffer.isBuffer(r.cnic_enc)).toBe(true);
    expect(decryptCnic(keys, r.cnic_enc)).toBe(CNIC);
    // Nothing in the row holds the number in a readable form.
    const dump = JSON.stringify(r) + r.cnic_enc.toString("latin1") + r.cnic_lookup.toString("latin1") + r.cnic_lookup.toString("hex");
    expect(dump).not.toContain(CNIC);
    expect(dump).not.toContain(CNIC.slice(0, 9));
    // The admin sees the whole number, formatted.
    expect((await svc.adminView(w)).cnic).toBe("35202-1234567-1");
  });

  // Security 2: one CNIC, one worker; the error does not say whose it is.
  it("refuses a number another worker already submitted", async () => {
    const { db, svc, worker, user, files } = await newEnv();
    const [a, b] = [await worker(), await worker()];
    await svc.submit(a, submitReq(CNIC));
    const err = (await svc.submit(b, submitReq("35202-1234567-1")).catch((e: unknown) => e)) as { message: string };
    expect(err).toMatchObject({ status: 409, code: "cnic_taken" });
    expect(err.message).not.toMatch(new RegExp(`${a}|Worker`));
    expect(await rowOf(db, b)).toBeUndefined();
    expect(files()).toHaveLength(1); // b's photo was not kept
    // Two workers racing with the same number: exactly one gets it.
    const [c, d] = [await worker(), await worker()];
    const results = await Promise.all([c, d].map((id) => code(svc.submit(id, submitReq("6110112345678")))));
    expect(results.sort()).toEqual(["", "cnic_taken"]);
    // Not accepted frees the number: the real owner can use it.
    await svc.decide(a, await user("customer"), "rejected", "number_mismatch");
    expect((await svc.submit(b, submitReq(CNIC))).status).toBe("pending");
  });

  // Security 3: without a usable key the server still answers, but submitting is 503.
  it.each([
    ["missing", null, false],
    ["malformed", "not-a-key", false],
    ["PRIVATE_DIR inside the media folder", undefined, true],
  ])("is unavailable when CNIC_KEY is %s", async (_name, k, inMedia) => {
    const { svc, worker, files } = await newEnv({ key: k as string | null | undefined, inMedia });
    const w = await worker();
    expect((await svc.own(w)).available).toBe(false);
    const err = await svc.submit(w, submitReq(CNIC)).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 503, code: "verification_unavailable" });
    expect(String((err as Error).message)).not.toContain(CNIC);
    expect(files()).toEqual([]);
  });

  // Security 4 and 7: the photo goes to the private folder under a random name; a resubmission removes the old file.
  it("keeps the photo private under a random name and deletes the old one on resubmission", async () => {
    const { svc, worker, user, files, mediaDir, privateDir } = await newEnv();
    const w = await worker();
    const photo = jpeg();
    await svc.submit(w, submitReq(CNIC, photo, `${w}-${CNIC}.jpg`));
    const [first] = files();
    // 16 random bytes; the same worker and number get a different name next time (checked below).
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(readFileSync(path.join(privateDir, "cnic", first))).toEqual(Buffer.from(photo));
    expect(readdirSync(mediaDir)).toEqual([]); // nothing in the public folder

    // Served with the type read from the content, never cached or sniffed.
    const res = await svc.photo(w);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(Buffer.from(photo));

    await svc.decide(w, await user("customer"), "rejected", "not_cnic");
    expect(files()).toEqual([first]); // kept while not accepted, for the record
    await svc.submit(w, submitReq(CNIC, png(), "card.jpg")); // named .jpg, really a PNG
    const after = files();
    expect(after).toHaveLength(1);
    expect(after[0]).not.toBe(first);
    expect((await svc.photo(w)).headers.get("content-type")).toBe("image/png");
    expect(await code(svc.photo(424242))).toBe("not_found");
  });

  it("checks the photo by content and size", async () => {
    const { svc, worker, files } = await newEnv();
    const w = await worker();
    expect(await code(svc.submit(w, submitReq(null)))).toBe("invalid_cnic");
    expect(await code(svc.submit(w, submitReq("1234")))).toBe("invalid_cnic");
    expect(await code(svc.submit(w, submitReq(CNIC, null)))).toBe("invalid_photo");
    expect(await code(svc.submit(w, submitReq(CNIC, new Uint8Array())))).toBe("invalid_photo");
    expect(await code(svc.submit(w, submitReq(CNIC, Buffer.from("<html><script>x</script>"), "card.jpg")))).toBe("invalid_photo");
    expect(await code(svc.submit(w, submitReq(CNIC, jpeg(maxPhoto))))).toBe("photo_too_large");
    expect(await code(svc.submit(w, new Request("http://x/", { method: "POST", body: "cnic=" + CNIC })))).toBe("bad_request");
    expect(files()).toEqual([]);
    expect((await svc.submit(w, submitReq(CNIC, webp(), "card"))).status).toBe("pending");
    // No worker profile: nothing to verify.
    const { svc: other, user } = await newEnv();
    expect(await code(other.submit(await user("worker"), submitReq(CNIC)))).toBe("not_found");
  });

  // Security 8 and 1: submissions and decisions are logged as events, never with the number;
  // nothing is sent anywhere over the network (the AI gateway included).
  it("logs events without the number and calls no outside service", async () => {
    const { svc, worker, user } = await newEnv();
    const lines = captureLogs();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const [w, w2] = [await worker(), await worker()];
    const admin = await user("customer");
    await svc.submit(w, submitReq(CNIC));
    await code(svc.submit(w2, submitReq(CNIC)));
    await code(svc.submit(w2, submitReq("12345")));
    await svc.adminView(w);
    await svc.decide(w, admin, "verified", null);
    await svc.submit(w2, submitReq("6110112345678"));
    await svc.decide(w2, admin, "rejected", "number_mismatch");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(lines).toEqual([
      `identity check: worker ${w} submitted a card`,
      `identity check: worker ${w} verified by admin ${admin}`,
      `identity check: worker ${w2} submitted a card`,
      `identity check: worker ${w2} rejected (number_mismatch) by admin ${admin}`,
    ]);
    for (const l of lines) for (const n of [CNIC, "6110112345678", "35202-1234567-1"]) expect(l).not.toContain(n);
  });

  // Security 5: the worker's own view has only these fields.
  it("the worker's own view has no number and no photo", async () => {
    const { svc, worker } = await newEnv();
    const w = await worker();
    await svc.submit(w, submitReq(CNIC));
    const own = await svc.own(w);
    expect(Object.keys(own).sort()).toEqual(["available", "cnic_masked", "decided_at", "reason", "status", "submitted_at"]);
    const text = JSON.stringify(own);
    expect(text).not.toContain(CNIC);
    expect(text).not.toContain("35202-1234567");
    expect(text).not.toMatch(/photo|cnic\//);
  });

  it("an admin view cannot read a number stored under another key", async () => {
    const { db, svc, worker } = await newEnv();
    const w = await worker();
    const lines = captureLogs();
    await svc.submit(w, submitReq(CNIC));
    const other = cnicKeys({ cnicKey: randomBytes(32).toString("base64"), authDev: false })!;
    await db.query("UPDATE identity_checks SET cnic_enc = $2 WHERE worker_id = $1", [w, encryptCnic(other, CNIC)]);
    expect((await svc.adminView(w)).cnic).toBeNull();
    expect(lines.join("\n")).toContain("cannot be decrypted");
    expect(lines.join("\n")).not.toContain(CNIC);
  });
});
