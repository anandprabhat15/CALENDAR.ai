import type { ChatMessage, ChatStreamEvent } from "@calendar-ai/shared";
import {
  ApiError,
  type Content,
  type GenerateContentConfig,
  type GenerateContentResponse,
  GoogleGenAI,
  type Part,
  type ThinkingConfig,
  ThinkingLevel,
} from "@google/genai";
import type { DateTime } from "luxon";
import { config } from "../config.js";
import type { ProposalStore } from "../proposals.js";
import type { CalendarProvider } from "../providers/CalendarProvider.js";
import { systemPrompt } from "./prompt.js";
import { type ToolContext, tools } from "./tools.js";

// Model → tool → model rounds before giving up. A normal question needs one or two.
const MAX_STEPS = 6;

const toolsByName = new Map(tools.map((t) => [t.name, t]));
const declarations = tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters }));

// Statuses that mean "this model can't take the request right now", worth trying another model for.
const RETRYABLE = new Set([429, 500, 503, 504]);

// An overloaded model sometimes hangs instead of returning 503. If the first chunk of a reply
// hasn't arrived by this deadline, move on. The last model gets longer: nothing comes after it.
const FIRST_CHUNK_MS = 12_000;
const LAST_MODEL_FIRST_CHUNK_MS = 30_000;

// After a model fails, skip it for a while so every message doesn't wait out the same failure.
const COOLDOWN_MS = 2 * 60_000;
const coolingUntil = new Map<string, number>();

/** The configured models minus those cooling down (or all of them, if every one is). */
function modelsToTry(): string[] {
  const all = [config.geminiModel, ...config.geminiFallbackModels];
  const ready = all.filter((m) => (coolingUntil.get(m) ?? 0) <= Date.now());
  return ready.length > 0 ? ready : all;
}

let client: GoogleGenAI | undefined;
function gemini(): GoogleGenAI {
  if (!config.geminiApiKey) throw new Error("GEMINI_API_KEY is not set");
  // The SDK's default is 5 attempts with backoff up to 60 s, far too slow for a chat.
  // Retry once quickly, then let openStream fall back to another model.
  client ??= new GoogleGenAI({
    apiKey: config.geminiApiKey,
    httpOptions: { timeout: 45_000, retryOptions: { attempts: 2, initialDelay: 1, maxDelay: 2 } },
  });
  return client;
}

export class ModelTimeoutError extends Error {}

// Nothing streams until the model finishes thinking, and picking a calendar tool needs little
// reasoning, so keep thinking short. Gemini 3 takes a level; 2.5 takes a token budget.
function thinkingFor(model: string): ThinkingConfig {
  return model.startsWith("gemini-2.") ? { thinkingBudget: 0 } : { thinkingLevel: ThinkingLevel.LOW };
}

/** Yields an already-read first chunk, then the rest of the stream. */
async function* resume(
  first: IteratorResult<GenerateContentResponse>,
  rest: AsyncIterator<GenerateContentResponse>,
): AsyncGenerator<GenerateContentResponse> {
  for (let next = first; !next.done; next = await rest.next()) yield next.value;
}

/**
 * Starts a streamed request on the first model that begins answering in time. Returns the
 * stream and the models still in play, starting with the one that worked, so the rest of the
 * turn stays on that model (thought signatures from one model aren't valid for another).
 */
async function openStream(
  models: string[],
  contents: Content[],
  requestConfig: GenerateContentConfig,
  signal: AbortSignal,
  emit: (event: ChatStreamEvent) => void,
) {
  for (const [i, model] of models.entries()) {
    const isLast = i === models.length - 1;
    // One controller per attempt: aborted by the user leaving, or by the first-chunk deadline.
    const attempt = new AbortController();
    const cancel = () => attempt.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const deadline = setTimeout(cancel, isLast ? LAST_MODEL_FIRST_CHUNK_MS : FIRST_CHUNK_MS);
    try {
      const stream = await gemini().models.generateContentStream({
        model,
        contents,
        config: { ...requestConfig, thinkingConfig: thinkingFor(model), abortSignal: attempt.signal },
      });
      const iterator = stream[Symbol.asyncIterator]();
      const first = await iterator.next();
      clearTimeout(deadline); // it's answering: no deadline for the rest of the reply
      coolingUntil.delete(model);
      return { stream: resume(first, iterator), models: models.slice(i) };
    } catch (err) {
      clearTimeout(deadline);
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) throw err;
      const timedOut = attempt.signal.aborted;
      const overloaded = err instanceof ApiError && RETRYABLE.has(err.status);
      if (timedOut || overloaded) coolingUntil.set(model, Date.now() + COOLDOWN_MS);
      if (isLast || !(timedOut || overloaded)) throw timedOut ? new ModelTimeoutError(`${model} did not respond in time`) : err;
      console.warn(`${model} ${timedOut ? "timed out" : `unavailable (${(err as ApiError).status})`}, falling back to ${models[i + 1]}`);
      emit({ type: "status", text: "The AI is busy, trying a backup model…" });
    }
  }
  throw new Error("No Gemini models configured");
}

export interface AgentRun {
  messages: ChatMessage[];
  provider: CalendarProvider;
  proposals: ProposalStore;
  now: DateTime; // already in the user's time zone
  emit: (event: ChatStreamEvent) => void;
  signal: AbortSignal;
}

/**
 * The agent loop. Gemini either answers (text, streamed straight to the client) or asks for
 * tools; we run them, append the results to the conversation and ask again.
 */
export async function runAgent({ messages, provider, proposals, now, emit, signal }: AgentRun): Promise<void> {
  const ctx: ToolContext = {
    provider,
    proposals,
    timeZone: now.zoneName!,
    now,
    onProposal: (proposal) => emit({ type: "proposal", proposal }),
  };
  const contents: Content[] = messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] }));
  const requestConfig: GenerateContentConfig = {
    systemInstruction: systemPrompt(now, provider.self),
    tools: [{ functionDeclarations: declarations }],
  };
  let models = modelsToTry();

  for (let step = 0; step < MAX_STEPS; step++) {
    const opened = await openStream(models, contents, requestConfig, signal, emit);
    const stream = opened.stream;
    models = opened.models;

    // Keep every part exactly as received: Gemini attaches thought signatures to them and
    // expects them back unchanged in the next request.
    const parts: Part[] = [];
    for await (const chunk of stream) {
      for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
        parts.push(part);
        if (part.text && !part.thought) emit({ type: "text", text: part.text });
      }
    }

    const calls = parts.flatMap((p) => (p.functionCall ? [p.functionCall] : []));
    if (calls.length === 0) return;

    contents.push({ role: "model", parts });
    const results: Part[] = [];
    for (const call of calls) {
      const tool = toolsByName.get(call.name ?? "");
      emit({ type: "status", text: tool?.status ?? "Working…" });
      const response = tool
        ? await tool.execute(call.args ?? {}, ctx).catch((err: unknown) => {
            console.error(`Tool ${call.name} failed:`, err);
            return { error: "The tool failed. Tell the user something went wrong and to try again." };
          })
        : { error: `Unknown tool "${call.name}".` };
      results.push({ functionResponse: { id: call.id, name: call.name, response } });
    }
    contents.push({ role: "user", parts: results });
  }

  emit({ type: "text", text: "\n\nI couldn't finish that one. Could you ask it in a more specific way?" });
}
