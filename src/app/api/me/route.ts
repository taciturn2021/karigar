import { identity, withApi, workerCard } from "@/server/app";
import { meHandler } from "@/server/identity/http";

export const GET = withApi((req, ctx) => meHandler(identity(), workerCard)(req, ctx), { auth: true, anyRole: true });
