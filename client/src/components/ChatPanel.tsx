import type { Briefing, ChatMessage, Proposal, ProposalStatus } from "@calendar-ai/shared";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { confirmProposal, fetchBriefing, streamChat } from "../api";
import { browserTimeZone, formatSpan } from "../format";
import { useSpeechInput } from "../useSpeechInput";
import BriefingCard from "./BriefingCard";
import { MicIcon, SendIcon } from "./Icons";
import ProposalCard from "./ProposalCard";

interface UiMessage extends ChatMessage {
  /** Shown in the chat but never sent back to the AI as history. */
  error?: boolean;
  /** Cards the assistant proposed in this reply. */
  proposals?: Proposal[];
}

const outcomeNote: Record<ProposalStatus, string> = {
  pending: "not answered yet",
  confirmed: "confirmed by the user",
  cancelled: "cancelled by the user",
  expired: "expired without an answer",
  failed: "failed to save",
};

// The AI only sees text history, so each card's outcome is written into it. That way the
// assistant knows on the next turn whether its proposal was actually confirmed.
function historyText(message: UiMessage): string {
  const notes = (message.proposals ?? []).map((p) => {
    const action = p.action === "rsvp" ? `rsvp ${p.response}` : p.action;
    return `[Card: ${action} "${p.title}" ${formatSpan(p.start, p.end)} (${outcomeNote[p.status]})]`;
  });
  return [message.text, ...notes].filter(Boolean).join("\n");
}

interface Props {
  /** Called after a confirmed change, so the calendar can reload. */
  onCalendarChange: () => void;
  /** Changes whenever the calendar changes (any source), so the briefing can refresh. */
  calendarVersion: number;
  /** A question sent from elsewhere (e.g. the insights tab); a new id means send it. */
  ask?: { text: string; id: number } | null;
}

const suggestions = [
  "What does my Wednesday look like?",
  "Find 30 minutes with Priya and Rahul next week",
  "Do I have any conflicts this week?",
];

const timeZone = browserTimeZone;

export default function ChatPanel({ onCalendarChange, calendarVersion, ask }: Props) {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const speech = useSpeechInput(setDraft);

  // The briefing is cheap (no AI call), so it simply reloads whenever the calendar changes.
  useEffect(() => {
    fetchBriefing(timeZone)
      .then(setBriefing)
      .catch(() => setBriefing(null));
  }, [calendarVersion]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, status]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (ask) void send(ask.text);
    // Only a new request (new id) should send; `send` changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask?.id]);

  // Replaces the last message (the reply being streamed) with a changed copy.
  function updateReply(change: (reply: UiMessage) => UiMessage) {
    setMessages((current) => [...current.slice(0, -1), change(current[current.length - 1])]);
  }

  // Replaces a card in place: the same proposal with a new status, or (after an edit) the
  // new proposal that took its place.
  function updateProposal(updated: Proposal, replaces = updated.id) {
    setMessages((current) =>
      current.map((m) =>
        m.proposals?.some((p) => p.id === replaces)
          ? { ...m, proposals: m.proposals.map((p) => (p.id === replaces ? updated : p)) }
          : m,
      ),
    );
    if (updated.status === "confirmed") onCalendarChange();
  }

  // For replies with several cards (e.g. moving all Friday 1:1s): confirm each in turn. Each
  // confirm is still its own idempotent request, so a retry can't apply anything twice.
  async function confirmAll(proposals: Proposal[]) {
    for (const p of proposals) {
      try {
        updateProposal(await confirmProposal(p.id));
      } catch {
        // The card itself shows its state; carry on with the rest.
      }
    }
  }

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy) return;

    const history: ChatMessage[] = [
      ...messages.filter((m) => !m.error).map((m) => ({ role: m.role, text: historyText(m) })).filter((m) => m.text),
      { role: "user", text: question },
    ];
    setMessages([...messages, { role: "user", text: question }, { role: "model", text: "" }]);
    setDraft("");
    setBusy(true);
    setStatus("Thinking…");

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await streamChat(
        { messages: history, timeZone },
        (event) => {
          if (event.type === "status") setStatus(event.text);
          else if (event.type === "proposal") {
            updateReply((reply) => ({ ...reply, proposals: [...(reply.proposals ?? []), event.proposal] }));
          } else if (event.type === "text") {
            setStatus(null);
            updateReply((reply) => ({ ...reply, text: reply.text + event.text }));
          } else if (event.type === "error") {
            updateReply((reply) => ({ ...reply, text: event.message, error: true }));
          }
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        updateReply((reply) => ({ ...reply, text: err instanceof Error ? err.message : "Something went wrong.", error: true }));
      }
    } finally {
      setBusy(false);
      setStatus(null);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(draft);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send(draft);
    }
  }

  return (
    <div className="chat">
      <div className="chat-log">
        {messages.length === 0 && (
          <div className="chat-empty">
            {briefing && <BriefingCard briefing={briefing} onAsk={(q) => void send(q)} />}
            <p className="chat-welcome">How can I help with your week?</p>
            <p className="muted">Ask about your schedule, find time with people, or spot clashes.</p>
            {suggestions.map((s) => (
              <button key={s} type="button" className="suggestion" onClick={() => void send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {messages.map((m, i) => {
          const pending = m.proposals?.filter((p) => p.status === "pending") ?? [];
          return (
            <div key={i} className={`turn ${m.role}`}>
              {m.text && <div className={`bubble ${m.role}${m.error ? " error" : ""}`}>{m.text}</div>}
              {m.proposals?.map((p) => <ProposalCard key={p.id} proposal={p} onChange={updateProposal} />)}
              {pending.length > 1 && (
                <button type="button" className="confirm-all" onClick={() => void confirmAll(pending)}>
                  Confirm all {pending.length}
                </button>
              )}
            </div>
          );
        })}
        {status && (
          <div className="chat-status">
            <span className="typing" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            {status}
          </div>
        )}
        <div ref={endRef} />
      </div>
      <form className="chat-input" onSubmit={onSubmit}>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="e.g. Find an hour with Meera on Thursday"
          rows={2}
          maxLength={4000}
        />
        {speech.supported && (
          <button
            type="button"
            className={`mic${speech.listening ? " listening" : ""}`}
            onClick={speech.listening ? speech.stop : speech.start}
            aria-label={speech.listening ? "Stop listening" : "Speak your request"}
            title={speech.error ?? (speech.listening ? "Listening… click to stop" : "Speak your request")}
          >
            <MicIcon />
          </button>
        )}
        <button type="submit" disabled={busy || !draft.trim()} aria-label="Send">
          <SendIcon />
        </button>
      </form>
    </div>
  );
}
