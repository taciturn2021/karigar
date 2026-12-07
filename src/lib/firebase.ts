// Firebase Auth: the browser signs in here and sends the ID token to the API on every call.
import { initializeApp } from 'firebase/app'
import { getAuth, type Auth } from 'firebase/auth'

/**
 * Local testing against an API started with AUTH_DEV=1: NEXT_PUBLIC_DEV_AUTH=<name> sends `dev:<role>-<name>` and skips Firebase.
 * `?dev_as=<who>` on a sign-in page sends `dev:<who>-<name>` instead, e.g. the admin that ADMINS lists as dev:admin-<name>.
 */
export const DEV: string | undefined = process.env.NEXT_PUBLIC_DEV_AUTH || undefined
const DEV_KEY = 'karigar:dev'
export function setDevUser(role: string) {
  const as = new URLSearchParams(location.search).get('dev_as')
  sessionStorage.setItem(DEV_KEY, `dev:${as && /^[\w-]{1,40}$/.test(as) ? as : role}-${DEV}`)
}

let cached: Auth | undefined
/** Created on first use, so dev mode runs without Firebase settings. */
export function auth() {
  if (!cached) {
    cached = getAuth(initializeApp({
      // Written out in full: Next.js puts NEXT_PUBLIC_ values into the browser code at build time.
      apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
      authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
      projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
      appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
    }))
    // ponytail: no reCAPTCHA. Firebase then accepts only the test phone numbers registered in the project
    // (the demo logins); real numbers are refused. To take real numbers, delete this line: the captcha returns.
    cached.settings.appVerificationDisabledForTesting = true
  }
  return cached
}

/** A fresh ID token (Firebase renews it when it is close to its one-hour expiry), or null when signed out. */
export async function idToken(): Promise<string | null> {
  if (DEV) return sessionStorage.getItem(DEV_KEY)
  await auth().authStateReady()
  return (await auth().currentUser?.getIdToken()) ?? null
}
