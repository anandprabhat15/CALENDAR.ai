import type {
  ApiError,
  Briefing,
  BriefingResponse,
  CalendarEvent,
  ChatRequest,
  ChatStreamEvent,
  EventFields,
  EventResponse,
  EventsResponse,
  Insights,
  InsightsResponse,
  Proposal,
  ProposalEdit,
  ProposalResponse,
  SessionResponse,
} from "@calendar-ai/shared";

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

// Called when the server says the session is gone (expired, signed out elsewhere, server
// restarted without a fixed SESSION_SECRET), so the app can go back to the welcome screen.
let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

/** fetch that turns error responses into Errors carrying the server's message. */
async function request(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.ok) return res;
  if (res.status === 401) onUnauthorized();
  const body = (await res.json().catch(() => null)) as ApiError | null;
  throw new Error(body?.error ?? `Request failed (${res.status})`);
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  return (await request(url, init)).json() as Promise<T>;
}

// ---- Session

export function fetchSession(): Promise<SessionResponse> {
  return getJson<SessionResponse>("/api/session");
}

export function startDemo(timeZone: string): Promise<SessionResponse> {
  return getJson<SessionResponse>("/api/session/demo", jsonBody("POST", { timeZone }));
}

export async function signOut(): Promise<void> {
  await request("/api/session/logout", { method: "POST" });
}

// ---- Briefing

export async function fetchBriefing(timeZone: string): Promise<Briefing> {
  const params = new URLSearchParams({ timeZone });
  return (await getJson<BriefingResponse>(`/api/briefing?${params}`)).briefing;
}

export async function fetchInsights(timeZone: string, date: string): Promise<Insights> {
  const params = new URLSearchParams({ timeZone, date });
  return (await getJson<InsightsResponse>(`/api/insights?${params}`)).insights;
}

// ---- Calendar

/** start and end are ISO 8601 strings with an offset. */
export async function fetchEvents(start: string, end: string): Promise<CalendarEvent[]> {
  const params = new URLSearchParams({ start, end });
  const { events } = await getJson<EventsResponse>(`/api/events?${params}`);
  return events;
}

// The user's own edits in the grid. They save straight away (no proposal card needed).

export async function createEvent(fields: EventFields): Promise<CalendarEvent> {
  return (await getJson<EventResponse>("/api/events", jsonBody("POST", fields))).event;
}

export async function updateEvent(id: string, changes: Partial<EventFields>): Promise<CalendarEvent> {
  return (await getJson<EventResponse>(`/api/events/${encodeURIComponent(id)}`, jsonBody("PATCH", changes))).event;
}

export async function deleteEvent(id: string): Promise<void> {
  await request(`/api/events/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Edits a pending card. Returns the replacement proposal (it has a new ID). */
export async function reviseProposal(id: string, edit: ProposalEdit): Promise<Proposal> {
  const { proposal } = await getJson<ProposalResponse>(`/api/proposals/${encodeURIComponent(id)}/revise`, jsonBody("POST", edit));
  return proposal;
}

/** Applies a change the assistant proposed. Safe to retry: the server applies it once. */
export async function confirmProposal(id: string): Promise<Proposal> {
  const { proposal } = await getJson<ProposalResponse>(`/api/proposals/${encodeURIComponent(id)}/confirm`, { method: "POST" });
  return proposal;
}

export async function cancelProposal(id: string): Promise<Proposal> {
  const { proposal } = await getJson<ProposalResponse>(`/api/proposals/${encodeURIComponent(id)}/cancel`, { method: "POST" });
  return proposal;
}

/**
 * Sends the conversation and calls onEvent for each Server-Sent Event in the reply.
 * EventSource only supports GET, so this reads the POST response body as a stream instead.
 */
export async function streamChat(chat: ChatRequest, onEvent: (event: ChatStreamEvent) => void, signal: AbortSignal) {
  const res = await request("/api/chat", { ...jsonBody("POST", chat), signal });
  if (!res.body) throw new Error("The reply couldn't be read.");

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    // Events end with a blank line; anything after the last one is incomplete, so keep it.
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      const data = block.split("\n").find((line) => line.startsWith("data: "));
      if (data) onEvent(JSON.parse(data.slice("data: ".length)) as ChatStreamEvent);
    }
  }
}
