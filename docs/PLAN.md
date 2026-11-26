# CALENDAR.ai: AI-native Google Calendar for business users (job assignment)

## Context

Job assignment: "You are an SDE at Google Calendar. Reimagine the calendar for business users. Build an AI-native app that manages the user's Google Calendar." Deliverables: a **working prototype** and the **thought process**. New standalone project: its own folder and git repo, sharing no code with shareX or the zGPT/Saurabh material. The owner wants concepts explained before code and a step-by-step build, covering as many features as possible.

Decisions made: **Gemini** as the LLM, **real Google Calendar + Demo mode**, **Express + Vite React (TypeScript)** in a fully separate repo, **phased scope that covers as many features as possible**, where every phase ends in a working, deployable state.

## Product thesis (the "10X")

Today the calendar is a passive grid that the user maintains. AI-native means the user states intent and the calendar does the work, with the user approving every change.

| Business-user pain | Feature |
|---|---|
| Scheduling back-and-forth | NL scheduling: "30 min with Priya and Rahul next week, not before 11" → slot search → 3 ranked options → one-click book |
| Last-minute clashes | Conflict detection + suggested resolution (which to move, and to where) |
| Walking in unprepared | Daily briefing: agenda, gaps, back-to-backs, meetings with no agenda |
| No idea where time goes | Insights: meeting vs focus hours, category split, recurring load, streaks |
| Meetings eat deep work | Focus-time protection: weekly focus goal, auto-proposed focus blocks |
| Bulk edits are painful | Multi-step commands: "Move all my Friday 1:1s to Monday afternoon" |
| Typing is slow | Voice input (browser Web Speech API, no server cost) |

## Core design principles

1. **The LLM handles language; code handles time math.** Gemini parses intent and explains. Pure, unit-tested functions compute free slots, overlaps, durations and time zones.
2. **Propose → confirm → execute.** Reads are free. Every write (create/move/delete/RSVP) comes back as a proposal card. Nothing changes until the user clicks Confirm. Each proposal has an idempotency key, so a retry can't double-book.
3. **Fixed, backend-owned tools.** The model only *requests* tools; the server validates arguments with zod and runs them for the signed-in user only.
4. **`CalendarProvider` adapter.** `GoogleCalendarProvider` (googleapis) and `DemoCalendarProvider` (seeded in-memory week, with fake colleagues and their availability). The rest of the app doesn't know which one is active.

## Architecture

```
Browser (React + Vite)
  FullCalendar week/day view │ AI chat / command bar (+ mic) │ proposal cards │ briefing │ insights
        │  REST  +  SSE for streamed AI replies
Express 5 API (TypeScript, Node)
  ├─ auth/      Google OAuth 2.0 auth-code flow (server-side); "Try demo" creates a demo session
  ├─ session    encrypted httpOnly cookie: tokens, timezone, preferences (no DB in MVP)
  ├─ agent/     Gemini function-calling loop, max ~6 tool steps, "now" + user tz in system prompt
  ├─ tools/     list_events, find_free_slots, check_conflicts, get_insights,
  │             propose_create_event, propose_update_event, propose_delete_event, propose_focus_blocks
  ├─ engine/    pure scheduling functions (free/busy merge, slot ranking by working hours,
  │             buffers, focus goals, overlap detection, insights math)
  ├─ proposals  in-memory store with 10-min TTL; POST /api/proposals/:id/confirm executes
  ├─ providers/ CalendarProvider → Google | Demo
  └─ limits     per-session rate limit on AI calls (protects the Gemini free-tier quota)
Production: Express serves the built client → one process, one origin, cookies just work
```

Storage choice: no database for the MVP. Tokens and preferences go in an encrypted cookie session, and proposals stay in memory because they're short-lived. The reason: Render's free disk is wiped on every deploy, and a DB adds setup without improving the demo. Postgres (Neon free tier) can be added later if insights need history.

Google APIs: `events.list/insert/patch/delete`, `freebusy.query`, `calendarList.list`. Scope: `calendar.events` + `calendar.readonly` (minimum needed).

## Tech stack and why

- **TypeScript everywhere.** A calendar app passes many structured objects around: events, time ranges, attendees, tool arguments, proposals. Static types catch mistakes like mixing a start time with an end time, a missing time zone or a wrong field name at compile time instead of in front of a reviewer. Using one language for client and server also lets them share type definitions such as `CalendarEvent` and `Proposal`, so the API contract can't drift.
- **npm workspaces (`server` + `client` in one repo).** The two halves change together: a new tool on the server usually needs a new card in the UI. One repo means one install, one commit per feature and shared types, without the overhead of publishing packages. Workspaces are built into npm, so no extra tool such as Turborepo or Nx is needed for a project this size.
- **Node.js + Express 5 (backend).** The backend's job is mostly input/output: calling Google Calendar, calling Gemini, streaming responses. Node's event loop handles many waiting network calls cheaply. Express is minimal and explicit, so OAuth redirects, cookie sessions and SSE streaming are plain middleware and routes with no hidden framework behaviour. Express 5 forwards errors from async route handlers automatically, which removes a whole class of unhandled-promise bugs. In production it also serves the built client, so the app runs as one process on one origin: no CORS setup, and the session cookie works without cross-site settings.
- **Why not Next.js:** server components and its routing conventions would add a lot to learn without making the AI features any better. A plain API server keeps the agent loop and auth flow easy to see and explain.
- **React (frontend).** The UI is state-heavy: calendar data, chat messages, pending proposals and streaming text all update at once. React's component model maps cleanly onto the pieces (CalendarView, ChatPanel, ProposalCard), and it has the largest ecosystem of calendar and chart components.
- **Vite (frontend build).** Near-instant dev server start and hot reload, native TypeScript support and an optimised production build, all with almost no configuration. Its dev proxy forwards `/api` calls to Express, so development behaves like the single-origin production setup.
- **FullCalendar (React, MIT standard views).** Drawing a correct week grid (overlapping events, all-day rows, time zones, drag-to-move) is a project in itself. FullCalendar is a mature, widely used library for exactly this, so build time goes into the AI, which is what the assignment is judged on.
- **googleapis (official Google Node client).** It handles the OAuth 2.0 flow, refreshes access tokens automatically and provides typed Calendar API methods. The official client tracks API changes, so there's no hand-written HTTP code to maintain.
- **Gemini via @google/genai.** The brief is "you are an SDE at Google Calendar", so Google's own model is the natural choice to present. It supports function calling, which the agent loop depends on, and its free tier covers reviewer traffic. Check the current model name in Google's docs when building, not from memory.
- **zod.** The model's tool arguments are untrusted input: it can send a malformed date or a missing field. zod validates every tool call at runtime before anything runs, and the same schema produces the JSON schema given to Gemini. That gives one source of truth for each tool's shape.
- **Luxon.** Business calendars cross time zones, and daylight-saving changes break naive JavaScript `Date` arithmetic (for example, a "9 am every Monday" meeting that shifts by an hour). Luxon has explicit time-zone-aware date types and handles DST correctly.
- **Vitest.** The scheduling engine is pure functions, which is ideal for unit tests. Vitest runs TypeScript directly with no extra setup, is fast, and uses the familiar Jest-style API.
- **Server-Sent Events (SSE) for chat.** AI replies arrive token by token. SSE is plain HTTP that streams from server to browser, which is all a chat reply needs, and it's simpler than WebSockets since the client never has to push mid-stream.
- **Render (free web service).** Deploys a Node app straight from a Git repo with HTTPS included, which Google OAuth redirect URIs require. It's free for a prototype. Trade-offs: a cold start after idle and an ephemeral disk, which is why there's no database in the MVP.

## Project layout

`d:\CLAUDE\PROJECTS\CALENDAR.ai\` (own git repo; product name: CALENDAR.ai)
```
server/src/{index.ts, auth/, agent/, tools/, engine/, providers/, proposals.ts, limits.ts}
server/test/   (engine + tools tests)
client/src/{App.tsx, components/{CalendarView, ChatPanel, ProposalCard, Briefing, Insights}, api.ts}
docs/THOUGHT_PROCESS.md   README.md   .env.example
```

## Phases (each ends working and deployable)

0. **Scaffold:** workspaces, Express + Vite, Demo provider with a seeded week, FullCalendar rendering it.
1. **Scheduling engine:** free-slot search, overlap detection, ranking, plus Vitest tests (tz/DST edges).
2. **AI core:** Gemini agent loop, read tools, streaming chat panel ("What's my Thursday look like?").
3. **Writes:** proposal cards + confirm endpoint + idempotency. NL scheduling works end to end in Demo.
4. **Google:** OAuth flow, `GoogleCalendarProvider`, the "Sign in with Google" / "Try demo" landing.
5. **Briefing + conflicts:** daily briefing on load, conflict detection with suggested fixes.
6. **Insights + focus time:** insights panel (charts), weekly focus goal, proposed focus blocks.
7. **Power features:** bulk reschedule, voice input, RSVP suggestions.
8. **Ship:** rate limits, deploy to Render, README, THOUGHT_PROCESS.md (problem, personas, prioritisation, architecture, trade-offs, what's next).

## Gotchas to handle

- Google OAuth "Testing" mode only lets listed test users sign in, their refresh tokens expire after 7 days, and an "unverified app" warning appears. Fix: Demo mode for reviewers, and list the owner plus known reviewers as test users.
- `freebusy` only sees colleagues who share calendars or are in the same Workspace. With personal Gmail, attendee availability falls back to the user's own calendar (Demo mode simulates colleagues).
- Gemini free-tier rate limits: per-session limiter + clear "slow down" message.
- Render cold start of about 1 min after idle: note it in the README.
- Owner setup needed: Google Cloud project + OAuth client + Calendar API enabled, and a Gemini API key. I'll walk through it in Phase 4. The owner does the console steps; I can't sign in for them.

## Verification

- `npm test`: engine unit tests (slot finding, overlaps, working hours, DST).
- Scripted prompts in Demo mode: "book 30 min with Priya tomorrow afternoon", "what's my day", "move Friday 1:1s to Monday", "protect 2 hours of focus daily". Check the proposal → confirm → grid update.
- Real Google account: confirmed changes appear on calendar.google.com, and declining a proposal changes nothing.
- Deployed URL: Demo mode works in an incognito window with no sign-in.
