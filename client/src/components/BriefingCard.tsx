import type { Briefing } from "@calendar-ai/shared";
import { formatDay, formatMinutes, formatTime } from "../format";

interface Props {
  briefing: Briefing;
  /** Hands a follow-up to the assistant, e.g. "Help me fix my clashes this week". */
  onAsk: (question: string) => void;
}

// The day at a glance, computed by the server from the calendar (no AI call). Problems link
// straight into the assistant, which proposes fixes as confirmable cards.
const when = (iso: string) => `${formatDay(iso)} ${formatTime(iso)}`;

export default function BriefingCard({ briefing: b, onAsk }: Props) {
  const day = new Date(`${b.date}T12:00:00`);
  const dayLabel = day.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

  // Name the exact items and dates, so the assistant can't read "this week" more narrowly.
  const fixClashes = `Help me fix these clashes: ${b.conflicts.map((c) => `"${c.a.title}" and "${c.b.title}" on ${when(c.start)}`).join("; ")}`;
  const answerInvites = `Help me answer these invitations: ${b.pendingInvites.map((e) => `"${e.title}" on ${when(e.start)}`).join("; ")}`;

  return (
    <section className="briefing" aria-label="Daily briefing">
      <div className="briefing-head">
        <span className="briefing-label">{b.label}</span>
        <span className="muted">{dayLabel}</span>
      </div>

      <div className="briefing-stats">
        <div>
          <strong>{b.meetingCount}</strong>
          <span>meetings</span>
        </div>
        <div>
          <strong>{formatMinutes(b.meetingMinutes)}</strong>
          <span>in meetings</span>
        </div>
        <div>
          <strong>{formatMinutes(b.freeMinutes)}</strong>
          <span>free</span>
        </div>
      </div>
      {b.longestFree && (
        <p className="briefing-line">
          Longest free stretch: {formatTime(b.longestFree.start)}–{formatTime(b.longestFree.end)}
        </p>
      )}

      {b.conflicts.length > 0 && (
        <div className="briefing-issue danger">
          <div className="briefing-issue-title">
            {b.conflicts.length === 1 ? "1 clash" : `${b.conflicts.length} clashes`} in the next 7 days
          </div>
          {b.conflicts.map((c) => (
            <div key={`${c.a.id}-${c.b.id}`} className="briefing-item">
              {c.a.title} × {c.b.title} · {formatDay(c.start)} {formatTime(c.start)}
            </div>
          ))}
          <button type="button" onClick={() => onAsk(fixClashes)}>
            Fix clashes
          </button>
        </div>
      )}

      {b.pendingInvites.length > 0 && (
        <div className="briefing-issue warn">
          <div className="briefing-issue-title">
            {b.pendingInvites.length === 1 ? "1 invitation" : `${b.pendingInvites.length} invitations`} waiting for you
          </div>
          {b.pendingInvites.map((e) => (
            <div key={e.id} className="briefing-item">
              {e.title} · {formatDay(e.start)} {formatTime(e.start)}
            </div>
          ))}
          <button type="button" onClick={() => onAsk(answerInvites)}>
            Answer invitations
          </button>
        </div>
      )}

      {b.streaks.map((s) => (
        <div key={s.start} className="briefing-issue">
          <div className="briefing-issue-title">
            Back-to-back {formatTime(s.start)}–{formatTime(s.end)}
          </div>
          <div className="briefing-item">{s.titles.join(" → ")}</div>
        </div>
      ))}

      {b.noAgenda.length > 0 && (
        <div className="briefing-issue">
          <div className="briefing-issue-title">No agenda yet</div>
          {b.noAgenda.map((e) => (
            <div key={e.id} className="briefing-item">
              {e.title} · {formatTime(e.start)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
