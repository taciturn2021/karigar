import { verification, withApi } from "@/server/app";
import { decideHandler } from "@/server/verification/http";

export const POST = withApi<{ id?: string }>((req, ctx) => decideHandler(verification())(req, ctx), { auth: true, admin: true });
