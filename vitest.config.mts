import { defineConfig } from "vitest/config";

// Resolves the "@/..." imports of the route files (tsconfig paths), so tests can call them directly.
// The build leaves a copy of src in .next/standalone; its tests are not run again.
export default defineConfig({ resolve: { tsconfigPaths: true }, test: { exclude: ["**/node_modules/**", ".next/**"] } });
