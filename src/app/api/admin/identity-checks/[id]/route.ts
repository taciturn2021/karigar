import { verification, withApi } from "@/server/app";
import { adminViewHandler } from "@/server/verification/http";

export const GET = withApi<{ id?: string }>((req, ctx) => adminViewHandler(verification())(req, ctx), { auth: true, admin: true });
