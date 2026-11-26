import { useState } from "react";
import { browserTimeZone } from "../format";
import { SparkleIcon } from "./Icons";

interface Props {
  googleEnabled: boolean;
  onStartDemo: () => Promise<void>;
  /** Why the last Google sign-in didn't complete, from the ?auth_error= the server redirects with. */
  authError?: string | null;
}

const authErrors: Record<string, string> = {
  denied: "Google sign-in was cancelled.",
  scopes: "CALENDAR.ai needs permission to view and edit your calendar events. Please allow it when signing in.",
  failed: "Google sign-in didn't complete. Please try again.",
};

const highlights = [
  { title: "Find time in one sentence", text: "“30 minutes with Priya and Rahul next week, not before 11”: ranked options with reasons." },
  { title: "You stay in control", text: "Every change the AI suggests arrives as a card. Nothing moves until you confirm." },
  { title: "Catch problems early", text: "Double bookings, busy attendees and out-of-hours meetings are flagged before you commit." },
];

// First screen: try a demo calendar, or connect a real Google Calendar.
export default function Welcome({ googleEnabled, onStartDemo, authError }: Props) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function startDemo() {
    setStarting(true);
    setError(null);
    try {
      await onStartDemo();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start the demo.");
      setStarting(false);
    }
  }

  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="brand welcome-brand">
          <span className="brand-mark">
            <SparkleIcon />
          </span>
          <h1>
            CALENDAR<span className="brand-ai">.ai</span>
          </h1>
        </div>
        <p className="welcome-tagline">Tell your calendar what you need. It finds the time, prepares the change, and waits for your OK.</p>

        <ul className="welcome-highlights">
          {highlights.map((h) => (
            <li key={h.title}>
              <strong>{h.title}</strong>
              <span>{h.text}</span>
            </li>
          ))}
        </ul>

        <div className="welcome-actions">
          <button type="button" className="primary" disabled={starting} onClick={() => void startDemo()}>
            {starting ? "Starting…" : "Try the demo calendar"}
          </button>
          {googleEnabled ? (
            // A full page navigation: the server redirects to Google and back.
            <a className="secondary" href={`/api/auth/google?timeZone=${encodeURIComponent(browserTimeZone)}`}>
              Sign in with Google
            </a>
          ) : (
            <span className="secondary disabled" title="Google sign-in isn't configured on this server yet">
              Sign in with Google · coming soon
            </span>
          )}
        </div>
        <p className="welcome-note">
          The demo is a realistic work week of your own, in your time zone. No account needed.
          {googleEnabled && " With Google, changes you confirm go to your real calendar and invite your guests."}
        </p>
        {authError && <p className="welcome-error">{authErrors[authError] ?? authErrors.failed}</p>}
        {error && <p className="welcome-error">{error}</p>}
      </div>
    </div>
  );
}
