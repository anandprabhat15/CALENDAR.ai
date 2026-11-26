import { useState } from "react";
import CalendarView from "./components/CalendarView";
import ChatPanel from "./components/ChatPanel";
import { SparkleIcon } from "./components/Icons";
import { eventKinds } from "./eventKind";

export default function App() {
  // Bumped after the user confirms a change, so the calendar reloads its events.
  const [calendarVersion, setCalendarVersion] = useState(0);

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark">
            <SparkleIcon />
          </span>
          <h1>
            CALENDAR<span className="brand-ai">.ai</span>
          </h1>
        </div>
        <div className="header-right">
          <span className="pill">Demo calendar</span>
          <span className="avatar" title="You">
            Y
          </span>
        </div>
      </header>
      <main className="app-main">
        <section className="panel calendar-pane">
          <ul className="legend">
            {eventKinds.map(({ kind, label }) => (
              <li key={kind} className={`legend-item ev-${kind}`}>
                <span className="legend-dot" />
                {label}
              </li>
            ))}
          </ul>
          <div className="calendar-body">
            <CalendarView version={calendarVersion} />
          </div>
        </section>
        <aside className="panel assistant-pane">
          <ChatPanel onCalendarChange={() => setCalendarVersion((v) => v + 1)} />
        </aside>
      </main>
    </div>
  );
}
