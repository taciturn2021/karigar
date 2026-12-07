import { safety, withApi } from "@/server/app";
import { handleHandler } from "@/server/safety/http";

export const POST = withApi<{ id?: string }>((req, ctx) => handleHandler(safety())(req, ctx), { auth: true, admin: true });
