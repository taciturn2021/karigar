import { withApi, workers } from "@/server/app";
import { searchHandler } from "@/server/workers/http";

export const GET = withApi((req, ctx) => searchHandler(workers())(req, ctx), { auth: true });
