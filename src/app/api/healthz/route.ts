import { withApi } from "@/server/app";
import { db } from "@/server/platform/db";
import { healthz } from "@/server/platform/health";
import { redis } from "@/server/platform/redis";

export const GET = withApi(() => healthz(db(), redis()));
