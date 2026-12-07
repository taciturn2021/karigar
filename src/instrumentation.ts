// Runs once when the server starts; the check itself needs Node APIs, so it lives in server/startup.ts.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    await import("./server/startup");
  }
}
