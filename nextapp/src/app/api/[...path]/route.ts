import { withApi } from "@/server/app";

// Unknown /api paths answer like Go's ServeMux: a plain-text 404 (still counted by the per-IP limit).
const notFound = withApi(
  () => new Response("404 page not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } }),
);
export { notFound as GET, notFound as POST, notFound as PUT, notFound as PATCH, notFound as DELETE };
