import type { SessionResponse } from "@calendar-ai/shared";
import { useEffect, useState } from "react";
import { fetchSession, setUnauthorizedHandler, signOut, startDemo } from "./api";
import AssistantPane from "./components/AssistantPane";
import CalendarView from "./components/CalendarView";
import { SparkleIcon } from "./components/Icons";
import Welcome from "./components/Welcome";
import { eventKinds } from "./eventKind";
import { browserTimeZone } from "./format";

export default function App() {
  // undefined while the first check runs; then the server's answer.
  const [state, setState] = useState<SessionResponse | undefined>();
  const [loadError, setLoadError] = useState<string | null>(null);
  // Bumped after the user confirms a change, so the calendar reloads its events.
  const [calendarVersion, setCalendarVersion] = useState(0);
  // Set when the server sends us back from a Google sign-in that didn't complete.
  const [authError] = useState(() => new URLSearchParams(window.location.search).get("auth_error"));

  useEffect(() => {
    if (authError) window.history.replaceState(null, "", "/"); // tidy the address bar
  }, [authError]);

  useEffect(() => {
    fetchSession()
      .then(setState)
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : "Couldn't reach the server."));
    // Any 401 later (session expired or ended elsewhere) returns to the welcome screen.
    setUnauthorizedHandler(() => setState((s) => (s ? { ...s, session: null } : s)));
  }, []);

  if (loadError) return <div className="app-message">{loadError}</div>;
  if (!state) return <div className="app-message">Loading…</div>;

  const { session } = state;
  if (!session) {
    return (
      <Welcome
        googleEnabled={state.googleEnabled}
        authError={authError}
        onStartDemo={async () => setState(await startDemo(browserTimeZone))}
      />
    );
  }

  async function onSignOut() {
    await signOut().catch(() => {}); // leaving anyway
    setState((s) => (s ? { ...s, session: null } : s));
  }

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
          <span className="pill">{session.mode === "demo" ? "Demo calendar" : session.user.email}</span>
          <span className="avatar" title={session.user.name}>
            {session.user.name.charAt(0).toUpperCase()}
          </span>
          <button type="button" className="header-button" onClick={() => void onSignOut()}>
            {session.mode === "demo" ? "Exit demo" : "Sign out"}
          </button>
        </div>
      </header>
      {/* Keyed by the user, so switching sessions starts a fresh chat and calendar. */}
      <main className="app-main" key={session.user.email + session.mode}>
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
          <AssistantPane calendarVersion={calendarVersion} onCalendarChange={() => setCalendarVersion((v) => v + 1)} />
        </aside>
      </main>
    </div>
  );
}
