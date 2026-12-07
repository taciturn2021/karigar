import { withApi, workers } from "@/server/app";
import { saveProfileHandler } from "@/server/workers/http";

export const PUT = withApi((req, ctx) => saveProfileHandler(workers())(req, ctx), { auth: true });
// In Go, GET /api/workers/me matches GET /api/workers/{id} and fails with 400 "invalid id".
export { GET } from "../[id]/route";
