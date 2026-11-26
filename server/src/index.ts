import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ApiError,
  BriefingResponse,
  ChatStreamEvent,
  EventResponse,
  EventsResponse,
  InsightsResponse,
  ProposalResponse,
  SessionInfo,
  SessionResponse,
} from "@calendar-ai/shared";
import { ApiError as GeminiError } from "@google/genai";
import express from "express";
import { DateTime, IANAZone } from "luxon";
import { z } from "zod";
import { ModelTimeoutError, runAgent } from "./agent/agent.js";
import { buildBriefing } from "./briefing.js";
import { buildInsights } from "./insights.js";
import { config } from "./config.js";
import { GOOGLE_SCOPES, oauthClient } from "./googleAuth.js";
import { ProposalError } from "./proposals.js";
import { RateLimiter } from "./rateLimit.js";
import { CalendarAuthError } from "./providers/GoogleCalendarProvider.js";
import { type SessionData, getSession } from "./session.js";
import { type Workspace, type WorkspaceSession, Workspaces } from "./workspaces.js";

declare global {
  namespace Express {
    interface Locals {
      /** Set by requireWorkspace: the signed-in visitor's calendar and proposals. */
      workspace: Workspace;
      /** Set by requireWorkspace: the session's id, used as the rate-limit key. */
      sessionId: string;
    }
  }
}

const workspaces = new Workspaces();
setInterval(() => workspaces.sweep(), 60_000).unref();

const timeZone = z.string().refine((tz) => IANAZone.isValidZone(tz), "unknown time zone");

const eventsQuery = z
  .object({
    start: z.iso.datetime({ offset: true }),
    end: z.iso.datetime({ offset: true }),
  })
  .transform(({ start, end }) => ({ start: new Date(start), end: new Date(end) }))
  .refine(({ start, end }) => end > start, "end must be after start")
  .refine(
    ({ start, end }) => end.getTime() - start.getTime() <= config.maxRangeDays * 86_400_000,
    `range can be at most ${config.maxRangeDays} days`,
  );

function badRequest(res: express.Response, error: string) {
  const body: ApiError = { error };
  res.status(400).json(body);
}

// ---- Rate limits: protect the Gemini quota and server memory on a public demo.
const TEN_MINUTES = 10 * 60_000;
const chatPerSession = new RateLimiter(config.chatPerSessionPer10Min, TEN_MINUTES);
const chatPerIp = new RateLimiter(config.chatPerIpPer10Min, TEN_MINUTES);
const writesPerSession = new RateLimiter(config.writesPerSessionPerMin, 60_000);
const demoStartsPerIp = new RateLimiter(config.demoStartsPerIpPerMin, 60_000);
setInterval(() => [chatPerSession, chatPerIp, writesPerSession, demoStartsPerIp].forEach((l) => l.prune()), 60_000).unref();

const clientIp = (req: express.Request) => req.ip ?? "unknown";

function tooMany(res: express.Response, limiter: RateLimiter, key: string, error: string) {
  res.setHeader("Retry-After", String(limiter.retryAfter(key)));
  res.status(429).json({ error } satisfies ApiError);
}

const app = express();
// On Render the app sits behind a proxy; trust it so req.protocol reports https.
if (config.isProduction) app.set("trust proxy", 1);
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

// ---- Sessions: who is this visitor, and which calendar do they work with?

function activeSession(session: SessionData): WorkspaceSession | null {
  if (!session.id || !session.mode || !session.timeZone) return null;
  if (session.mode === "google" && !session.google) return null;
  return { id: session.id, mode: session.mode, timeZone: session.timeZone, google: session.google };
}

function describeSession(session: WorkspaceSession): SessionInfo {
  const self = workspaces.get(session).provider.self;
  return { mode: session.mode, timeZone: session.timeZone, user: { name: self.name ?? self.email, email: self.email } };
}

const googleEnabled = Boolean(config.google);

app.get("/api/session", async (req, res) => {
  const active = activeSession(await getSession(req, res));
  const body: SessionResponse = { session: active && describeSession(active), googleEnabled };
  res.json(body);
});

// Starts a fresh demo calendar for this visitor, laid out in their own time zone.
app.post("/api/session/demo", async (req, res) => {
  const input = z.object({ timeZone }).safeParse(req.body);
  if (!input.success) return badRequest(res, input.error.issues[0]?.message ?? "Invalid request");
  if (!demoStartsPerIp.allow(clientIp(req))) {
    return tooMany(res, demoStartsPerIp, clientIp(req), "Too many new demos from this network. Try again in a minute.");
  }
  if (workspaces.size >= config.maxWorkspaces) {
    res.status(503).json({ error: "The demo is very busy right now. Please try again in a few minutes." } satisfies ApiError);
    return;
  }
  const session = await getSession(req, res);
  if (session.id) workspaces.drop(session.id);
  session.id = randomUUID();
  session.mode = "demo";
  session.timeZone = input.data.timeZone;
  await session.save();
  const body: SessionResponse = { session: describeSession(activeSession(session)!), googleEnabled };
  res.json(body);
});

// ---- Sign in with Google (OAuth 2.0 authorization-code flow, done server-side)

/** Where Google sends the browser back: this same host, so it works through the Vite proxy too. */
function callbackUrl(req: express.Request): string {
  return `${req.protocol}://${req.get("host")}/api/auth/google/callback`;
}

app.get("/api/auth/google", async (req, res) => {
  if (!config.google) {
    res.status(404).json({ error: "Google sign-in isn't configured on this server." } satisfies ApiError);
    return;
  }
  const session = await getSession(req, res);
  // A random value Google hands back unchanged; the callback rejects anything else (CSRF).
  session.oauthState = randomUUID();
  const zone = timeZone.safeParse(req.query.timeZone);
  session.oauthTimeZone = zone.success ? zone.data : "UTC";
  await session.save();

  const url = oauthClient(callbackUrl(req)).generateAuthUrl({
    access_type: "offline", // we want a refresh token
    prompt: "consent", // Google only returns one on consent
    include_granted_scopes: true,
    scope: GOOGLE_SCOPES,
    state: session.oauthState,
  });
  res.redirect(url);
});

app.get("/api/auth/google/callback", async (req, res) => {
  const session = await getSession(req, res);
  const expected = session.oauthState;
  const zone = session.oauthTimeZone ?? "UTC";
  delete session.oauthState;
  delete session.oauthTimeZone;

  const fail = async (reason: "denied" | "scopes" | "failed") => {
    await session.save();
    res.redirect(`/?auth_error=${reason}`);
  };

  const { code, state, error } = req.query;
  if (error === "access_denied") return fail("denied");
  if (typeof code !== "string" || !expected || state !== expected) return fail("failed");

  try {
    const client = oauthClient(callbackUrl(req));
    const { tokens } = await client.getToken(code);
    // With granular consent the user may untick the calendar permission; without it the app can't work.
    const granted = tokens.scope?.split(" ") ?? [];
    if (!granted.includes("https://www.googleapis.com/auth/calendar.events")) return fail("scopes");
    if (!tokens.refresh_token || !tokens.id_token) throw new Error("Google didn't return the expected tokens");

    const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: config.google!.clientId });
    const profile = ticket.getPayload();
    if (!profile?.email) throw new Error("Google didn't share an email address");

    if (session.id) workspaces.drop(session.id);
    session.id = randomUUID();
    session.mode = "google";
    session.timeZone = zone;
    session.google = { refreshToken: tokens.refresh_token, email: profile.email, name: profile.name };
    await session.save();
    res.redirect("/");
  } catch (err) {
    console.error("Google sign-in failed:", err instanceof Error ? err.message : err);
    return fail("failed");
  }
});

app.post("/api/session/logout", async (req, res) => {
  const session = await getSession(req, res);
  if (session.id) workspaces.drop(session.id);
  session.destroy();
  res.status(204).end();
});

// Everything below works on the visitor's own workspace, so it needs a session.
const requireWorkspace: express.RequestHandler = async (req, res, next) => {
  const active = activeSession(await getSession(req, res));
  if (!active) {
    const body: ApiError = { error: "Start the demo or sign in first." };
    res.status(401).json(body);
    return;
  }
  res.locals.workspace = workspaces.get(active);
  res.locals.sessionId = active.id;
  next();
};
app.use(["/api/events", "/api/chat", "/api/proposals", "/api/briefing", "/api/insights"], requireWorkspace);

// Calendar changes (the user's own edits and confirmed cards) are limited per session.
app.use(["/api/events", "/api/proposals"], (req, res, next) => {
  if (req.method === "GET" || writesPerSession.allow(res.locals.sessionId)) return next();
  tooMany(res, writesPerSession, res.locals.sessionId, "That's a lot of changes at once. Please wait a moment.");
});

// Weekly insights for the week containing ?date= (default: this week). Plain code, no AI call.
app.get("/api/insights", async (req, res) => {
  const input = z.object({ timeZone, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).safeParse(req.query);
  if (!input.success) return badRequest(res, input.error.issues[0]?.message ?? "Invalid request");
  const now = DateTime.now().setZone(input.data.timeZone);
  const day = input.data.date ? DateTime.fromISO(input.data.date, { zone: input.data.timeZone }) : now;
  const body: InsightsResponse = { insights: await buildInsights(res.locals.workspace.provider, day) };
  res.json(body);
});

// The daily briefing: computed from the calendar, no AI call, so it's instant and free.
app.get("/api/briefing", async (req, res) => {
  const zone = timeZone.safeParse(req.query.timeZone);
  if (!zone.success) return badRequest(res, "unknown time zone");
  const body: BriefingResponse = { briefing: await buildBriefing(res.locals.workspace.provider, DateTime.now().setZone(zone.data)) };
  res.json(body);
});

app.get("/api/events", async (req, res) => {
  const query = eventsQuery.safeParse(req.query);
  if (!query.success) return badRequest(res, query.error.issues[0]?.message ?? "Invalid query");
  const body: EventsResponse = { events: await res.locals.workspace.provider.listEvents(query.data) };
  res.json(body);
});

// ---- The user's own edits in the grid (click, drag, resize, select). These are direct actions by
// the user, so they save immediately. Changes suggested by the AI always go through proposals.

const MAX_EVENT_MS = 24 * 60 * 60_000;
const eventFields = z.object({
  title: z.string().trim().min(1, "Title is required").max(120),
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
  description: z.string().max(2000).optional(),
  location: z.string().max(200).optional(),
});

function checkSpan(start: string, end: string): string | null {
  const ms = Date.parse(end) - Date.parse(start);
  if (ms <= 0) return "End must be after start";
  if (ms > MAX_EVENT_MS) return "Events can be at most 24 hours long";
  return null;
}

function notFound(res: express.Response) {
  const body: ApiError = { error: "That event no longer exists." };
  res.status(404).json(body);
}

app.post("/api/events", async (req, res) => {
  const fields = eventFields.safeParse(req.body);
  if (!fields.success) return badRequest(res, fields.error.issues[0]?.message ?? "Invalid event");
  const spanError = checkSpan(fields.data.start, fields.data.end);
  if (spanError) return badRequest(res, spanError);
  const body: EventResponse = { event: await res.locals.workspace.provider.createEvent({ ...fields.data, attendees: [] }) };
  res.status(201).json(body);
});

app.patch("/api/events/:id", async (req, res) => {
  const { provider } = res.locals.workspace;
  const existing = await provider.getEvent(req.params.id);
  if (!existing) return notFound(res);
  const changes = eventFields.partial().safeParse(req.body);
  if (!changes.success) return badRequest(res, changes.error.issues[0]?.message ?? "Invalid changes");
  const spanError = checkSpan(changes.data.start ?? existing.start, changes.data.end ?? existing.end);
  if (spanError) return badRequest(res, spanError);
  const body: EventResponse = { event: await provider.updateEvent(existing.id, changes.data) };
  res.json(body);
});

app.delete("/api/events/:id", async (req, res) => {
  const { provider } = res.locals.workspace;
  if (!(await provider.getEvent(req.params.id))) return notFound(res);
  await provider.deleteEvent(req.params.id);
  res.status(204).end();
});

// ---- AI chat

const chatRequest = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "model"]), text: z.string().min(1).max(4000) }))
    .min(1)
    .max(30)
    .refine((m) => m.at(-1)?.role === "user", "the last message must be from the user"),
  timeZone,
});

/** A message the user can act on, without leaking internals. */
function describeAiError(err: unknown): string {
  if (err instanceof ModelTimeoutError) return "The AI is taking too long right now. Please try again in a minute.";
  if (err instanceof GeminiError) {
    if (err.status === 429) return "The AI is busy right now (rate limit). Please try again in a minute.";
    if (err.status >= 500) return "The AI service is overloaded right now. Please try again in a minute.";
    if (err.status === 400 || err.status === 401 || err.status === 403) {
      return "The AI service rejected the request. Check that GEMINI_API_KEY in .env is valid.";
    }
  }
  return "Something went wrong talking to the AI. Please try again.";
}

// The reply streams as Server-Sent Events: each event is a line "data: <json>" plus a blank line.
app.post("/api/chat", async (req, res) => {
  const body = chatRequest.safeParse(req.body);
  if (!body.success) return badRequest(res, body.error.issues[0]?.message ?? "Invalid request");
  // Both limits: per session, and per IP so new sessions can't get around it.
  const { sessionId } = res.locals;
  if (!chatPerSession.allow(sessionId)) {
    return tooMany(res, chatPerSession, sessionId, "You've sent a lot of messages. Please wait a few minutes before asking again.");
  }
  if (!chatPerIp.allow(clientIp(req))) {
    return tooMany(res, chatPerIp, clientIp(req), "This network has sent a lot of messages. Please wait a few minutes.");
  }
  if (!config.geminiApiKey) {
    const error: ApiError = { error: "The AI isn't set up yet: add GEMINI_API_KEY to .env." };
    res.status(503).json(error);
    return;
  }

  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const send = (event: ChatStreamEvent) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  // Stop calling Gemini if the user closes the tab or sends a new message mid-reply.
  const controller = new AbortController();
  res.on("close", () => controller.abort());

  try {
    const { provider, proposals } = res.locals.workspace;
    await runAgent({
      messages: body.data.messages,
      provider,
      proposals,
      now: DateTime.now().setZone(body.data.timeZone),
      emit: send,
      signal: controller.signal,
    });
    send({ type: "done" });
  } catch (err) {
    if (!controller.signal.aborted) {
      console.error("Chat failed:", err);
      send({ type: "error", message: describeAiError(err) });
    }
  } finally {
    res.end();
  }
});

// ---- Proposals: the only way an AI suggestion changes the calendar is the user pressing Confirm.
// Confirming is idempotent, so a double click or retry still changes the calendar once.

async function respondWithProposal(res: express.Response, action: () => Promise<ProposalResponse["proposal"]>) {
  try {
    const body: ProposalResponse = { proposal: await action() };
    res.json(body);
  } catch (err) {
    if (!(err instanceof ProposalError)) throw err;
    const error: ApiError = { error: err.message };
    res.status(err.status).json(error);
  }
}

app.post("/api/proposals/:id/confirm", (req, res) =>
  respondWithProposal(res, () => res.locals.workspace.proposals.confirm(req.params.id)),
);

app.post("/api/proposals/:id/cancel", (req, res) =>
  respondWithProposal(res, async () => res.locals.workspace.proposals.cancel(req.params.id)),
);

const proposalEdit = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD").optional(),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "start must be HH:mm").optional(),
  durationMinutes: z.number().int().min(5).max(480).optional(),
  timeZone,
});

// The user edits a pending card before confirming. The reply is a new proposal (new ID,
// re-checked warnings) that replaces the old one, which can no longer be confirmed.
app.post("/api/proposals/:id/revise", (req, res) => {
  const edit = proposalEdit.safeParse(req.body);
  if (!edit.success) return badRequest(res, edit.error.issues[0]?.message ?? "Invalid edit");
  return respondWithProposal(res, () => res.locals.workspace.proposals.revise(req.params.id, edit.data));
});

// A revoked or expired Google sign-in: end the session so the app returns to the welcome screen.
const handleErrors: express.ErrorRequestHandler = async (err, req, res, next) => {
  if (!(err instanceof CalendarAuthError) || res.headersSent) return next(err);
  const session = await getSession(req, res);
  if (session.id) workspaces.drop(session.id);
  session.destroy();
  res.status(401).json({ error: "Your Google sign-in has expired. Please sign in again." } satisfies ApiError);
};

// In production the built client is served by this same server, so the app is one process on one origin.
const clientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../client/dist");
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  // SPA fallback: any non-API GET gets index.html.
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api/")) return next();
    res.sendFile(path.join(clientDist, "index.html"));
  });
}

app.use(handleErrors);

app.listen(config.port, () => {
  console.log(`CALENDAR.ai server running on http://localhost:${config.port}`);
});
