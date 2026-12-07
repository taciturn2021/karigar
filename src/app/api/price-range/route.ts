import { jobs, withApi } from "@/server/app";
import { priceRangeHandler } from "@/server/jobs/http";

export const GET = withApi((req, ctx) => priceRangeHandler(jobs())(req, ctx), { auth: true });
