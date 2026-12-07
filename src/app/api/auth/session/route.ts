import { identity, limits, withApi, workerCard } from "@/server/app";
import { sessionHandler } from "@/server/identity/http";

export const POST = withApi((req, ctx) => sessionHandler(identity(), workerCard)(req, ctx), {
  limits: [limits.session],
});
