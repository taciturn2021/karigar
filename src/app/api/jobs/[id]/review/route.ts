import { reviews, withApi } from "@/server/app";
import { createReviewHandler } from "@/server/reviews/http";

export const POST = withApi<{ id?: string }>((req, ctx) => createReviewHandler(reviews())(req, ctx), { auth: true });
