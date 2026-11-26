import type {
  ApiError,
  CalendarEvent,
  ChatRequest,
  ChatStreamEvent,
  EventFields,
  EventResponse,
  EventsResponse,
  Proposal,
  ProposalEdit,
  ProposalResponse,
} from "@calendar-ai/shared";

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiError | null;
    throw new Error(body?.error ?? `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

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
  const res = await fetch(`/api/events/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiError | null;
    throw new Error(body?.error ?? `Request failed (${res.status})`);
  }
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
export async function streamChat(request: ChatRequest, onEvent: (event: ChatStreamEvent) => void, signal: AbortSignal) {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as ApiError | null;
    throw new Error(body?.error ?? `Request failed (${res.status})`);
  }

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
