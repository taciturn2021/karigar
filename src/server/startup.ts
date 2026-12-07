import { config } from "./platform/config";
import { cnicKeys, usesDevKey } from "./verification/cnic";

// Refuse to start without a way to verify sign-ins: FIREBASE_PROJECT_ID, or
// AUTH_DEV=1 for local testing. Imported once from instrumentation.ts at server start.
const c = config();
if (!c.firebaseProjectId && !c.authDev) {
  console.error("set FIREBASE_PROJECT_ID (or AUTH_DEV=1 for local testing)");
  process.exit(1);
}
if (c.authDev) console.warn("WARNING: AUTH_DEV=1, accepting dev:<uid> tokens");
// Identity checks need CNIC_KEY. Without a usable one the server still runs; submitting a CNIC answers 503.
if (usesDevKey(c)) console.warn("WARNING: CNIC_KEY is not set, using the fixed development key for CNIC numbers");
else if (!cnicKeys(c)) console.error("CNIC_KEY is missing or is not 32 bytes of base64: identity checks are off");

// RUN_WORKER=1 makes this process the background worker as well (compose runs it as its own
// service with no published ports); otherwise it only serves the API.
if (process.env.RUN_WORKER === "1") {
  const { startWorker } = await import("./tasks/worker");
  startWorker();
}
