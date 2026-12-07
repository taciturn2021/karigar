import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// Local development reads the repo-root .env (shared with the Go API and the Vite app) so no
// secrets are copied into nextapp/. Variables already set in the shell win over the file.
// In Docker there is no ../.env; compose passes the environment instead.
const rootEnv = path.resolve(process.cwd(), "..", ".env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  // A self-contained server (node server.js) for the Docker image.
  output: "standalone",
  outputFileTracingRoot: process.cwd(),
  turbopack: { root: process.cwd() },
};

export default nextConfig;
