import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Media, maxUpload, parseMultipart, serveMedia, type MediaKind } from "./media";

const tempMedia = () => new Media(mkdtempSync(path.join(tmpdir(), "rr-media-")));

// upload builds a multipart request with one file part (or none) and parses it.
async function upload(field: string, filename: string, ctype: string, content: string): Promise<FormData> {
  const fd = new FormData();
  if (field) fd.append(field, new Blob([content], { type: ctype }), filename);
  return parseMultipart(new Request("http://x/", { method: "POST", body: fd }));
}

describe("Media.save", () => {
  it.each<[string, string, string, MediaKind, string]>([
    ["ext from filename", "voice.OGG", "application/octet-stream", "audio", ".ogg"],
    ["ext from content-type", "blob", "audio/webm;codecs=opus", "audio", ".webm"],
    ["photo from content-type", "blob", "image/jpeg", "photo", ".jpg"],
  ])("%s", async (_name, filename, ctype, kind, wantExt) => {
    const m = tempMedia();
    const url = await m.save(await upload("file", filename, ctype, "hello-bytes"), "file", kind);
    expect(url).toMatch(new RegExp(`^/media/${kind}/[0-9a-f]{32}\\${wantExt}$`));
    expect(readFileSync(m.path(url), "utf8")).toBe("hello-bytes");
  });

  it.each<[string, string, string, MediaKind]>([
    ["unsupported", "x.exe", "application/octet-stream", "audio"],
    ["wrong kind ext", "x.png", "application/octet-stream", "audio"],
  ])("%s is 400", async (_name, filename, ctype, kind) => {
    const form = await upload("file", filename, ctype, "x");
    await expect(tempMedia().save(form, "file", kind)).rejects.toMatchObject({ status: 400, code: "bad_request" });
  });

  it("missing field returns empty", async () => {
    expect(await tempMedia().save(await upload("", "", "", ""), "file", "audio")).toBe("");
  });

  it("caps the upload size", async () => {
    const big = new Request("http://x/", { method: "POST", body: "x", headers: { "content-length": String(maxUpload + 1), "content-type": "multipart/form-data; boundary=x" } });
    await expect(parseMultipart(big)).rejects.toMatchObject({ status: 400, message: "invalid upload" });
    const fd = new FormData();
    fd.append("file", new Blob([new Uint8Array(maxUpload + 1)]), "a.mp3");
    // Serialized first, without a content-length, so the cap applies while streaming.
    const enc = new Response(fd);
    const body = new Uint8Array(await enc.arrayBuffer());
    const stream = new ReadableStream({ start: (c) => (c.enqueue(body), c.close()) });
    const chunked = new Request("http://x/", { method: "POST", body: stream, duplex: "half", headers: { "content-type": enc.headers.get("content-type")! } } as RequestInit);
    await expect(parseMultipart(chunked)).rejects.toMatchObject({ status: 400 });
  });

  it("not multipart is 400", async () => {
    await expect(parseMultipart(new Request("http://x/", { method: "POST", body: "{}" }))).rejects.toMatchObject({ status: 400 });
    // A urlencoded form parses fine in the browser API but is not multipart, as in Go.
    await expect(parseMultipart(new Request("http://x/", { method: "POST", body: new URLSearchParams({ text: "hi" }) }))).rejects.toMatchObject({
      status: 400,
      message: "invalid upload",
    });
  });
});

describe("Media.path", () => {
  it.each(["/media/../etc/passwd", "/other/x", "/media/audio/../../x", "media/x", "/media/"])("rejects %s", (u) => {
    expect(() => tempMedia().path(u)).toThrow();
  });
});

describe("Media.saveBytes", () => {
  it("stores allowed types only", async () => {
    const m = tempMedia();
    const url = await m.saveBytes("audio", ".mp3", new TextEncoder().encode("ID3"));
    expect(url).toMatch(/^\/media\/audio\/.*\.mp3$/);
    expect(readFileSync(m.path(url), "utf8")).toBe("ID3");
    await expect(m.saveBytes("audio", ".exe", new Uint8Array())).rejects.toThrow();
    await expect(m.saveBytes("video" as MediaKind, ".mp4", new Uint8Array())).rejects.toThrow();
  });
});

describe("serveMedia", () => {
  const get = (m: Media, rest: string[], headers?: Record<string, string>) =>
    serveMedia(m, new Request("http://x/media/" + rest.join("/"), { headers }), rest);

  it("serves with content type and ranges", async () => {
    const m = tempMedia();
    const url = await m.saveBytes("audio", ".mp3", new TextEncoder().encode("0123456789"));
    const rest = url.slice("/media/".length).split("/");
    let res = await get(m, rest);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(await res.text()).toBe("0123456789");
    res = await get(m, rest, { range: "bytes=2-4" });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(await res.text()).toBe("234");
    res = await get(m, rest, { range: "bytes=-3" });
    expect(await res.text()).toBe("789");
    expect((await get(m, rest, { range: "bytes=20-" })).status).toBe(416);
  });

  it("404s outside the media dir, for directories and missing files", async () => {
    const m = tempMedia();
    writeFileSync(path.join(path.dirname(m.dir), "secret.txt"), "no");
    mkdirSync(path.join(m.dir, "audio"));
    for (const rest of [["..", "secret.txt"], ["audio", "..", "..", "secret.txt"], ["audio"], ["audio", "nope.mp3"], []]) {
      expect((await get(m, rest)).status).toBe(404);
    }
  });
});
