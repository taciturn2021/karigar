import { limits, withApi, workers } from "@/server/app";
import { onboardHandler } from "@/server/workers/http";

export const POST = withApi((req, ctx) => onboardHandler(workers())(req, ctx), { auth: true, limits: [limits.ai] });
// In Go, GET /api/workers/onboard matches GET /api/workers/{id} and fails with 400 "invalid id".
export { GET } from "../[id]/route";
