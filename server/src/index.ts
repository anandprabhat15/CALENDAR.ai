import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ApiError, ChatStreamEvent, EventResponse, EventsResponse, ProposalResponse } from "@calendar-ai/shared";
import { ApiError as GeminiError } from "@google/genai";
import express from "express";
import { DateTime, IANAZone } from "luxon";
import { z } from "zod";
import { ModelTimeoutError, runAgent } from "./agent/agent.js";
import { config } from "./config.js";
import { ProposalError, ProposalStore } from "./proposals.js";
import type { CalendarProvider } from "./providers/CalendarProvider.js";
import { DemoCalendarProvider } from "./providers/DemoCalendarProvider.js";

const provider: CalendarProvider = new DemoCalendarProvider(config.demoTimeZone);
const proposals = new ProposalStore();
setInterval(() => proposals.sweep(), 60_000).unref();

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

const app = express();
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/events", async (req, res) => {
  const query = eventsQuery.safeParse(req.query);
  if (!query.success) {
    const body: ApiError = { error: query.error.issues[0]?.message ?? "Invalid query" };
    res.status(400).json(body);
    return;
  }
  const body: EventsResponse = { events: await provider.listEvents(query.data) };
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

function badRequest(res: express.Response, error: string) {
  const body: ApiError = { error };
  res.status(400).json(body);
}

app.post("/api/events", async (req, res) => {
  const fields = eventFields.safeParse(req.body);
  if (!fields.success) return badRequest(res, fields.error.issues[0]?.message ?? "Invalid event");
  const spanError = checkSpan(fields.data.start, fields.data.end);
  if (spanError) return badRequest(res, spanError);
  const body: EventResponse = { event: await provider.createEvent({ ...fields.data, attendees: [] }) };
  res.status(201).json(body);
});

app.patch("/api/events/:id", async (req, res) => {
  const existing = await provider.getEvent(req.params.id);
  if (!existing) {
    const body: ApiError = { error: "That event no longer exists." };
    res.status(404).json(body);
    return;
  }
  const changes = eventFields.partial().safeParse(req.body);
  if (!changes.success) return badRequest(res, changes.error.issues[0]?.message ?? "Invalid changes");
  const spanError = checkSpan(changes.data.start ?? existing.start, changes.data.end ?? existing.end);
  if (spanError) return badRequest(res, spanError);
  const body: EventResponse = { event: await provider.updateEvent(existing.id, changes.data) };
  res.json(body);
});

app.delete("/api/events/:id", async (req, res) => {
  if (!(await provider.getEvent(req.params.id))) {
    const body: ApiError = { error: "That event no longer exists." };
    res.status(404).json(body);
    return;
  }
  await provider.deleteEvent(req.params.id);
  res.status(204).end();
});

const chatRequest = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "model"]), text: z.string().min(1).max(4000) }))
    .min(1)
    .max(30)
    .refine((m) => m.at(-1)?.role === "user", "the last message must be from the user"),
  timeZone: z.string().refine((tz) => IANAZone.isValidZone(tz), "unknown time zone"),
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
  if (!body.success) {
    const error: ApiError = { error: body.error.issues[0]?.message ?? "Invalid request" };
    res.status(400).json(error);
    return;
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

// The only way the calendar changes: the user presses Confirm on a card the AI proposed.
// Confirming is idempotent, so a double click or retry still changes the calendar once.
app.post("/api/proposals/:id/confirm", async (req, res) => {
  try {
    const body: ProposalResponse = { proposal: await proposals.confirm(req.params.id) };
    res.json(body);
  } catch (err) {
    if (!(err instanceof ProposalError)) throw err;
    const error: ApiError = { error: err.message };
    res.status(err.status).json(error);
  }
});

const proposalEdit = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD").optional(),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "start must be HH:mm").optional(),
  durationMinutes: z.number().int().min(5).max(480).optional(),
  timeZone: z.string().refine((tz) => IANAZone.isValidZone(tz), "unknown time zone"),
});

// The user edits a pending card before confirming. The reply is a new proposal (new ID,
// re-checked warnings) that replaces the old one, which can no longer be confirmed.
app.post("/api/proposals/:id/revise", async (req, res) => {
  const edit = proposalEdit.safeParse(req.body);
  if (!edit.success) return badRequest(res, edit.error.issues[0]?.message ?? "Invalid edit");
  try {
    const body: ProposalResponse = { proposal: await proposals.revise(req.params.id, edit.data) };
    res.json(body);
  } catch (err) {
    if (!(err instanceof ProposalError)) throw err;
    const error: ApiError = { error: err.message };
    res.status(err.status).json(error);
  }
});

app.post("/api/proposals/:id/cancel", (req, res) => {
  try {
    const body: ProposalResponse = { proposal: proposals.cancel(req.params.id) };
    res.json(body);
  } catch (err) {
    if (!(err instanceof ProposalError)) throw err;
    const error: ApiError = { error: err.message };
    res.status(err.status).json(error);
  }
});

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

app.listen(config.port, () => {
  console.log(`CALENDAR.ai server running on http://localhost:${config.port}`);
});
