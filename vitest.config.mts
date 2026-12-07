import { defineConfig } from "vitest/config";

// Resolves the "@/..." imports of the route files (tsconfig paths), so tests can call them directly.
export default defineConfig({ resolve: { tsconfigPaths: true } });
