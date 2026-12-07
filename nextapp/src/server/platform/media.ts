import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import path from "node:path";
import { badRequest, readBody } from "./errors";

// ponytail: media on a local volume; S3-compatible storage when the API runs on more than one host.

export type MediaKind = "audio" | "photo";

export const maxUpload = 20 << 20;

const allowedExt: Record<MediaKind, Set<string>> = {
  audio: new Set([".webm", ".ogg", ".mp3", ".m4a", ".mp4", ".wav"]),
  photo: new Set([".jpg", ".jpeg", ".png", ".webp"]),
};

const mimeExt: Record<string, string> = {
  "audio/webm": ".webm",
  "audio/ogg": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

// Content types for serving files back at /media/...
export const extType: Record<string, string> = {
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".wav": "audio/wav",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

// parseMultipart reads a multipart/form-data body of at most 20 MiB; anything else (including a
// urlencoded form, as with Go's ParseMultipartForm) is 400 "invalid upload".
export async function parseMultipart(req: Request): Promise<FormData> {
  try {
    const ct = req.headers.get("content-type") ?? "";
    if (!/^multipart\/form-data\s*;/i.test(ct)) throw new Error("not multipart");
    const body = await readBody(req, maxUpload);
    return await new Response(body, { headers: { "content-type": ct } }).formData();
  } catch {
    throw badRequest("invalid upload");
  }
}

async function write(dir: string, kind: MediaKind, ext: string, data: Uint8Array): Promise<string> {
  const name = randomBytes(16).toString("hex") + ext;
  const folder = path.join(dir, kind);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, name), data);
  return `/media/${kind}/${name}`;
}

// Media stores uploads under dir/<kind>/<random>.<ext> and maps public /media/... URLs back to paths.
export class Media {
  constructor(readonly dir: string) {}

  // save stores form file `field` and returns its public URL. A missing field returns "".
  // The extension comes from the file name, else from its content type, and must be allowed for kind.
  async save(form: FormData, field: string, kind: MediaKind): Promise<string> {
    const f = form.get(field);
    if (!(f instanceof File)) return "";
    const allow = allowedExt[kind];
    let ext = path.extname(f.name).toLowerCase();
    if (!allow.has(ext)) {
      ext = mimeExt[f.type.toLowerCase().split(";")[0].trim()] ?? "";
      if (!allow.has(ext)) throw badRequest("unsupported file type");
    }
    return write(this.dir, kind, ext, new Uint8Array(await f.arrayBuffer()));
  }

  // saveBytes stores generated media (e.g. text-to-speech audio) and returns its public URL.
  // ext must be in the allowlist for kind.
  async saveBytes(kind: MediaKind, ext: string, data: Uint8Array): Promise<string> {
    if (!allowedExt[kind]?.has(ext)) throw new Error(`media: "${ext}" not allowed for ${kind}`);
    return write(this.dir, kind, ext, data);
  }

  // path maps a public URL from save back to the file path on disk, refusing anything that could
  // leave the media directory.
  path(url: string): string {
    if (!url.startsWith("/media/") || url.includes("..")) throw badRequest("invalid media url");
    const root = path.resolve(this.dir);
    const p = path.join(root, url.slice("/media/".length));
    if (!p.startsWith(root + path.sep)) throw badRequest("invalid media url");
    return p;
  }
}

// serveMedia answers GET /media/<rest> like Go's http.FileServer for the files we store: correct
// content type, single byte ranges (Safari needs them for <audio>), 404 for anything that is not a
// regular file inside the media directory (no directory listings).
export async function serveMedia(m: Media, req: Request, rest: string[]): Promise<Response> {
  const notFound = () => new Response("404 page not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  let file: string;
  try {
    file = m.path("/media/" + rest.join("/"));
  } catch {
    return notFound();
  }
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return notFound();

  const headers = new Headers({
    "Content-Type": extType[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Last-Modified": st.mtime.toUTCString(),
  });
  let start = 0;
  let end = st.size - 1;
  let status = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), end);
    } else {
      start = Math.max(0, st.size - Number(range[2]));
    }
    if (start > end) {
      headers.set("Content-Range", `bytes */${st.size}`);
      return new Response(null, { status: 416, headers });
    }
    status = 206;
    headers.set("Content-Range", `bytes ${start}-${end}/${st.size}`);
  }
  headers.set("Content-Length", String(end - start + 1));
  if (req.method === "HEAD" || st.size === 0) return new Response(null, { status, headers });
  const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>;
  return new Response(stream, { status, headers });
}
