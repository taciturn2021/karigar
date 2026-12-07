// Server settings from environment variables, with local-development defaults.
// Read on each call so tests can change process.env; callers that need a value once
// (the pool, the Redis client) read it when they are created.

function env(key: string, fallback = ""): string {
  const v = process.env[key];
  return v ? v : fallback;
}

// csv splits a comma-separated value, dropping blanks.
function csv(s: string): string[] {
  return s
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
}

export function config() {
  return {
    databaseUrl: env("DATABASE_URL", "postgres://karigar:karigar@localhost:5432/karigar"),
    redisAddr: env("REDIS_ADDR", "localhost:6379"),
    redisPassword: env("REDIS_PASSWORD"),
    mediaDir: env("MEDIA_DIR", "./media"),
    firebaseProjectId: env("FIREBASE_PROJECT_ID"),
    googleCredentials: env("GOOGLE_APPLICATION_CREDENTIALS"),
    authDev: env("AUTH_DEV") === "1",
    corsOrigins: csv(env("CORS_ORIGINS")),
    // Who is an admin: phone numbers (+923001234567), email addresses, and with AUTH_DEV=1 dev tokens (dev:<name>).
    admins: csv(env("ADMINS")),
    // 32 bytes, base64: encrypts CNIC numbers and keys their duplicate check. Empty or malformed turns identity checks off.
    cnicKey: env("CNIC_KEY"),
    // CNIC card photos; never inside mediaDir, which is public at /media.
    privateDir: env("PRIVATE_DIR", "./private"),
  };
}
