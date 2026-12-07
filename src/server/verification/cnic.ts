import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";

// CNIC numbers: parsing, display, encryption at rest and the keyed duplicate check. Nothing here logs.

// CnicKeys are two independent keys derived from CNIC_KEY: one encrypts numbers, one keys the
// duplicate-check HMAC, so neither use can stand in for the other.
export type CnicKeys = { enc: Buffer; mac: Buffer };

// Used only with AUTH_DEV=1 and no CNIC_KEY, so local work and tests need no setup. Never on a server.
const devKey = createHash("sha256").update("roshan-rozgar local development cnic key").digest();

const derive = (key: Buffer, use: string) => Buffer.from(hkdfSync("sha256", key, "", use, 32));

// cnicKeys turns CNIC_KEY (32 bytes, base64) into the keys, or null when it is missing or malformed:
// identity checks are then off. Outside dev mode there is no built-in key.
export function cnicKeys(c: { cnicKey: string; authDev: boolean }): CnicKeys | null {
  let key: Buffer;
  if (c.cnicKey) {
    key = Buffer.from(c.cnicKey, "base64");
    if (key.length !== 32 || key.toString("base64") !== c.cnicKey.trim()) return null;
  } else if (c.authDev) key = devKey;
  else return null;
  return { enc: derive(key, "cnic encryption"), mac: derive(key, "cnic lookup") };
}

// usesDevKey is true when the fixed development key is in use (startup logs a warning).
export const usesDevKey = (c: { cnicKey: string; authDev: boolean }) => c.authDev && !c.cnicKey;

// cnicDigits reads a typed CNIC: 13 digits, with or without dashes and spaces; anything else is null.
export function cnicDigits(input: string): string | null {
  const d = input.replace(/[\s-]/g, "");
  return /^\d{13}$/.test(d) ? d : null;
}

// formatCnic writes 13 digits the way the card prints them: 12345-1234567-1.
export const formatCnic = (d: string) => `${d.slice(0, 5)}-${d.slice(5, 12)}-${d.slice(12)}`;

// maskCnic shows only the last four digits, in the card's layout: *****-****567-1.
export const maskCnic = (last4: string) => `*****-****${last4.slice(0, 3)}-${last4.slice(3)}`;

// encryptCnic returns IV (12 bytes, random per value) + auth tag (16) + ciphertext.
export function encryptCnic(k: CnicKeys, digits: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k.enc, iv);
  const ct = Buffer.concat([c.update(digits, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

// decryptCnic reverses encryptCnic; a wrong key or altered bytes throw.
export function decryptCnic(k: CnicKeys, blob: Buffer): string {
  const d = createDecipheriv("aes-256-gcm", k.enc, blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString("utf8");
}

// cnicLookup is the keyed hash behind the one-CNIC-one-worker unique index. Without the key it
// cannot be reversed by trying all numbers.
export const cnicLookup = (k: CnicKeys, digits: string) => createHmac("sha256", k.mac).update(digits).digest();

export type PhotoType = "image/jpeg" | "image/png" | "image/webp";

// photoType reads the file's first bytes; the name and the browser's content type are not trusted.
export function photoType(b: Uint8Array): PhotoType | null {
  const starts = (sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp"; // RIFF....WEBP
  return null;
}
