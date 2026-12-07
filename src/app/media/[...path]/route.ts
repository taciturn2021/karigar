import { media, withApi } from "@/server/app";
import { serveMedia } from "@/server/platform/media";

// GET /media/<kind>/<file>: files saved by uploads and the queue.
export const GET = withApi<{ path: string[] }>((req, { params }) => serveMedia(media(), req, params.path));
export const HEAD = GET;
