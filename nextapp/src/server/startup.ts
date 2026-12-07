import { config } from "./platform/config";

// Like the Go API, refuse to start without a way to verify sign-ins: FIREBASE_PROJECT_ID, or
// AUTH_DEV=1 for local testing. Imported once from instrumentation.ts at server start.
const c = config();
if (!c.firebaseProjectId && !c.authDev) {
  console.error("set FIREBASE_PROJECT_ID (or AUTH_DEV=1 for local testing)");
  process.exit(1);
}
if (c.authDev) console.warn("WARNING: AUTH_DEV=1, accepting dev:<uid> tokens");

// RUN_WORKER=1 makes this process the background worker as well (compose runs it as its own
// service with no published ports); otherwise it only serves the API.
if (process.env.RUN_WORKER === "1") {
  const { startWorker } = await import("./tasks/worker");
  startWorker();
}
