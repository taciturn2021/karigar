import { limits, problems, withApi } from "@/server/app";
import { describeHandler } from "@/server/problems/http";

export const POST = withApi((req, ctx) => describeHandler(problems())(req, ctx), { auth: true, limits: [limits.ai] });
