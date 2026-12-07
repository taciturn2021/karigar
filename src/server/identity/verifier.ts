import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

// Token is what a verified Firebase ID token tells us about the signed-in account. emailVerified is
// false for an email/password account whose owner has not confirmed the address.
export type Token = { uid: string; email: string; emailVerified: boolean; phone: string; name: string; picture: string };

// Verifier checks an ID token and returns its claims. Invalid or expired tokens reject.
export type Verifier = (idToken: string) => Promise<Token>;

// firebaseVerifier verifies ID tokens for projectId. Verification only needs the project id and
// Google's public signing keys (fetched without credentials), so credsFile is optional.
export function firebaseVerifier(projectId: string, credsFile = ""): Verifier {
  if (!projectId) throw new Error("FIREBASE_PROJECT_ID is not set");
  // One named app per project, reused across dev hot reloads.
  const name = `karigar-${projectId}`;
  const app =
    getApps().find((a) => a.name === name) ??
    initializeApp({ projectId, ...(credsFile ? { credential: cert(credsFile) } : {}) }, name);
  const auth = getAuth(app);
  return async (idToken) => {
    const t = await auth.verifyIdToken(idToken);
    const claim = (k: string) => (typeof t[k] === "string" ? (t[k] as string) : "");
    return { uid: t.uid, email: claim("email"), emailVerified: t.email_verified === true, phone: claim("phone_number"), name: claim("name"), picture: claim("picture") };
  };
}

// devVerifier accepts tokens of the form "dev:<uid>" (for curl and tests) and passes everything
// else to next. Enabled only when AUTH_DEV=1 (the server logs a warning at startup); never set it in production.
// ponytail: dev tokens let anyone act as any user; acceptable only on a local or test stack.
export function devVerifier(next: Verifier | null): Verifier {
  return async (idToken) => {
    if (idToken.startsWith("dev:") && idToken.length > 4) {
      const uid = idToken.slice(4);
      return { uid, email: "", emailVerified: false, phone: "", name: uid, picture: "" };
    }
    if (!next) throw new Error("not a dev token");
    return next(idToken);
  };
}

// verifierFromConfig picks the verifier at startup: Firebase when a
// project id is set, plus dev tokens when AUTH_DEV=1. It returns null when neither is configured;
// the server then refuses to start (see instrumentation.ts) and never authenticates anyone.
export function verifierFromConfig(c: { firebaseProjectId: string; googleCredentials: string; authDev: boolean }): Verifier | null {
  let v: Verifier | null = c.firebaseProjectId ? firebaseVerifier(c.firebaseProjectId, c.googleCredentials) : null;
  if (c.authDev) v = devVerifier(v);
  return v;
}
