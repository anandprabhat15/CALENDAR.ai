import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Load the repo-root .env in development. In production (Render) variables come from the
// dashboard and the file doesn't exist. Works from both src/ and dist/, which sit at the same depth.
try {
  process.loadEnvFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.env"));
} catch {
  // no .env file
}

function num(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const isProduction = process.env.NODE_ENV === "production";

/** Encrypts the session cookie. Required in production; a throwaway one is fine in development. */
function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (secret && secret.length >= 32) return secret;
  if (isProduction) throw new Error("SESSION_SECRET must be set to at least 32 characters in production.");
  console.warn("SESSION_SECRET is not set: using a random one, so sessions end when the server restarts.");
  return randomBytes(32).toString("hex");
}

/** OAuth client for "Sign in with Google", or undefined when not configured. */
function google(): { clientId: string; clientSecret: string } | undefined {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

export const config = {
  port: num("PORT", 3001),
  isProduction,
  sessionSecret: sessionSecret(),
  google: google(),
  // Longest range one events request may ask for, so a client can't ask for years of data.
  maxRangeDays: 62,
  // Limits that protect the Gemini quota and server memory on a public demo.
  chatPerSessionPer10Min: num("CHAT_LIMIT_PER_SESSION", 20),
  chatPerIpPer10Min: num("CHAT_LIMIT_PER_IP", 60),
  writesPerSessionPerMin: num("WRITE_LIMIT_PER_SESSION", 120),
  demoStartsPerIpPerMin: num("DEMO_STARTS_PER_IP", 10),
  maxWorkspaces: num("MAX_WORKSPACES", 2000),
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3.8-flash",
  // Tried in order when the main model is overloaded or out of quota. The lite models have
  // separate (larger) free quotas. gemini-2.5-flash is listed but closed to new users.
  geminiFallbackModels: (
    process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.7-flash,gemini-3.5-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite"
  )
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
};
