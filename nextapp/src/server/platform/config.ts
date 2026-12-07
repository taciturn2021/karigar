// Settings from the same environment variable names (and defaults) as the Go backend.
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
    databaseUrl: env("DATABASE_URL", "postgres://roshan:roshan@localhost:5432/roshan"),
    redisAddr: env("REDIS_ADDR", "localhost:6379"),
    redisPassword: env("REDIS_PASSWORD"),
    mediaDir: env("MEDIA_DIR", "./media"),
    firebaseProjectId: env("FIREBASE_PROJECT_ID"),
    googleCredentials: env("GOOGLE_APPLICATION_CREDENTIALS"),
    authDev: env("AUTH_DEV") === "1",
    corsOrigins: csv(env("CORS_ORIGINS")),
  };
}
