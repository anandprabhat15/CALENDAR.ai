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

export const config = {
  port: num("PORT", 3001),
  // Time zone the demo week is laid out in. Defaults to the machine's own zone.
  demoTimeZone: process.env.DEMO_TIME_ZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  // Longest range one events request may ask for, so a client can't ask for years of data.
  maxRangeDays: 62,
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
