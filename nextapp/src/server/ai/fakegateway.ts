// Test helper: a local HTTP server that answers like AI Gateway, so tests never call the real one.
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import { Gateway } from "./gateway";

export type Call = Record<string, any> & { _model: string; _path: string };
export type Reply = (path: string, model: string, body: Record<string, any>) => [number, unknown];

// newTest starts a fake gateway; reply decides the answer per call, and calls records each request
// body with "_model" and "_path" added.
export async function newTest(reply: Reply): Promise<{ g: Gateway; calls: Call[] }> {
  const calls: Call[] = [];
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const model = typeof body.model === "string" ? body.model : String(req.headers["ai-model-id"] ?? "");
      const p = new URL(req.url ?? "/", "http://x").pathname;
      calls.push({ ...body, _model: model, _path: p });
      const [code, out] = reply(p, model, body);
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out ?? null) + "\n");
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  onTestFinished(() => new Promise<void>((r) => srv.close(() => r())));
  const g = new Gateway({
    key: "k",
    baseURL: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`,
    stt: "microsoft/mai",
    sttFallback: "google/stt",
    llm: "llm-main",
    llmFallback: "llm-fb",
    jev: "jev",
    jevFallback: "jev-fb",
    tts: "tts-main",
    ttsFallback: "tts-fb",
  });
  return { g, calls };
}

export const chatReply = (text: string) => ({ choices: [{ message: { content: text } }] });

// audioFile writes a small fake clip with the given extension and returns its path.
export function audioFile(ext: string): string {
  const p = path.join(mkdtempSync(path.join(tmpdir(), "ai-")), "clip" + ext);
  writeFileSync(p, "fake audio");
  return p;
}
