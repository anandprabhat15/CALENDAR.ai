import type { Insights } from "@calendar-ai/shared";
import { useEffect, useState } from "react";
import { fetchInsights } from "../api";
import { eventKinds } from "../eventKind";
import { browserTimeZone, dateInput, formatMinutes } from "../format";

interface Props {
  /** Changes whenever the calendar changes, so the numbers refresh. */
  calendarVersion: number;
  onAsk: (question: string) => void;
}

const dayName = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" });
const dayLong = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

// Where the week's time goes. Computed by the server from the calendar (no AI call); the
// assistant is one click away to act on it, e.g. protecting focus time.
export default function InsightsPanel({ calendarVersion, onAsk }: Props) {
  const [week, setWeek] = useState<"this" | "next">("this");
  const [insights, setInsights] = useState<Insights | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const day = new Date();
    if (week === "next") day.setDate(day.getDate() + 7);
    setError(null);
    fetchInsights(browserTimeZone, dateInput(day))
      .then(setInsights)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Couldn't load insights."));
  }, [week, calendarVersion]);

  return (
    <div className="insights">
      <div className="segmented" role="tablist" aria-label="Week">
        {(["this", "next"] as const).map((w) => (
          <button key={w} type="button" role="tab" aria-selected={week === w} className={week === w ? "active" : ""} onClick={() => setWeek(w)}>
            {w === "this" ? "This week" : "Next week"}
          </button>
        ))}
      </div>
      {error && <p className="welcome-error">{error}</p>}
      {insights && <InsightsBody insights={insights} onAsk={onAsk} />}
    </div>
  );
}

function InsightsBody({ insights: s, onAsk }: { insights: Insights; onAsk: (q: string) => void }) {
  const focusShare = Math.min(1, s.focusMinutes / s.focusGoalMinutes);
  const meetingShare = s.workingMinutes ? s.meetingMinutes / s.workingMinutes : 0;
  const maxCategory = Math.max(1, ...Object.values(s.byCategory));
  const today = dateInput(new Date());
  const remaining = s.days.filter((d) => d.date >= today);
  const focusPrompt =
    remaining.length > 0
      ? `Protect 2 hours of focus time each working day from ${dayLong(remaining[0].date)} to ${dayLong(remaining.at(-1)!.date)}`
      : null;

  return (
    <>
      <div className="stat-grid">
        <div className="stat">
          <span className="stat-label">Meetings</span>
          <strong>{formatMinutes(s.meetingMinutes)}</strong>
          <span className="stat-sub">
            {s.meetingCount} meetings · {Math.round(meetingShare * 100)}% of working time
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">Focus time</span>
          <strong>{formatMinutes(s.focusMinutes)}</strong>
          <span className="stat-sub">of a {formatMinutes(s.focusGoalMinutes)} goal</span>
          <span className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(focusShare * 100)} aria-label="Focus goal progress">
            <span style={{ width: `${focusShare * 100}%` }} />
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">Free time</span>
          <strong>{formatMinutes(s.freeMinutes)}</strong>
          <span className="stat-sub">{s.deepWorkBlocks} blocks of 90 min or more</span>
        </div>
        <div className="stat">
          <span className="stat-label">Back-to-back runs</span>
          <strong>{s.backToBackRuns}</strong>
          <span className="stat-sub">3+ meetings with no break</span>
        </div>
      </div>

      {focusPrompt && s.focusMinutes < s.focusGoalMinutes && (
        <button type="button" className="insights-action" onClick={() => onAsk(focusPrompt)}>
          Protect focus time
        </button>
      )}

      <section className="chart" aria-labelledby="per-day-title">
        <h3 id="per-day-title">Meeting time per day</h3>
        {s.days.map((d) => (
          <div
            key={d.date}
            className="bar-row"
            title={`${dayLong(d.date)}: ${formatMinutes(d.meetingMinutes)} in meetings, ${formatMinutes(d.focusMinutes)} focus, ${formatMinutes(d.freeMinutes)} free`}
          >
            <span className="bar-label">{dayName(d.date)}</span>
            {/* The track is the working day; the fill is time in meetings. */}
            <span className="bar-track">
              <span className="bar-fill meetings" style={{ width: `${(d.meetingMinutes / d.workingMinutes) * 100}%` }} />
            </span>
            <span className="bar-value">
              {formatMinutes(d.meetingMinutes)}
              {d.date === s.busiestDay && <em> busiest</em>}
            </span>
          </div>
        ))}
      </section>

      <section className="chart" aria-labelledby="mix-title">
        <h3 id="mix-title">Time by type</h3>
        {eventKinds.map(({ kind, label }) => (
          <div key={kind} className={`bar-row ev-${kind}`} title={`${label}: ${formatMinutes(s.byCategory[kind])}`}>
            <span className="bar-label">
              <span className="legend-dot" /> {label}
            </span>
            <span className="bar-track bare">
              <span className="bar-fill" style={{ width: `${(s.byCategory[kind] / maxCategory) * 100}%` }} />
            </span>
            <span className="bar-value">{formatMinutes(s.byCategory[kind])}</span>
          </div>
        ))}
      </section>

      {/* The same numbers as a table, for screen readers. */}
      <table className="sr-only">
        <caption>Time per day</caption>
        <thead>
          <tr>
            <th>Day</th>
            <th>Meetings</th>
            <th>Focus</th>
            <th>Free</th>
          </tr>
        </thead>
        <tbody>
          {s.days.map((d) => (
            <tr key={d.date}>
              <td>{dayLong(d.date)}</td>
              <td>{formatMinutes(d.meetingMinutes)}</td>
              <td>{formatMinutes(d.focusMinutes)}</td>
              <td>{formatMinutes(d.freeMinutes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
