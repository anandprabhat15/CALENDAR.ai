# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**CALENDAR.ai** is an AI-native Google Calendar app for business users, built as a job assignment. The brief: "You are an SDE at Google Calendar. Reimagine the calendar from a business user perspective. Build an AI-native app which manages the user's Google Calendar." The deliverables are a working prototype and a thought-process document (`docs/THOUGHT_PROCESS.md`).

This is a standalone repo. It shares no code with shareX or any other project in `d:\CLAUDE\PROJECTS`.

**Status: all planned phases (0–8) are built.** Still open:
- a live Google sign-in test by the owner (the secret is now in `.env`)
- Render deploy: done on 2026-11-26. It's live at https://calendar-ai-ini8.onrender.com: a Blueprint from the public repo URL (no GitHub app connected), so it does NOT auto-deploy on push. Redeploy from the Render dashboard (Manual Deploy), as with shareX. The env vars were entered by the owner in Render. The OAuth client has the live callback URL as its third redirect URI.

The deliverables are the app and [docs/THOUGHT_PROCESS.md](docs/THOUGHT_PROCESS.md), written for the assignment reviewers. Keep that document consistent with the code (test count, features, limitations). The original plan is in [docs/PLAN.md](docs/PLAN.md). The README's roadmap lists what's next: an AI eval suite, a preferences screen, all-day events, meeting prep.

## Commands

Node.js 22. Run from the repo root.

```bash
npm install
npm run dev:server     # tsx watch, http://localhost:3001
npm run dev:client     # Vite, http://localhost:5173 (proxies /api to the server)
npm run build          # client: tsc --noEmit + vite build → client/dist; server: tsc → server/dist
npm start              # production: Express serves the API and client/dist on one port
npm test               # Vitest, server/test/*.test.ts
npm run typecheck      # server src, server tests and client (Vitest itself doesn't check types)
```

Secrets live in the repo-root `.env` (gitignored; `.env.example` lists the variables): `GEMINI_API_KEY`, plus optional `GEMINI_MODEL` (default `gemini-3.8-flash`, taken from the installed `@google/genai` README) and `GEMINI_FALLBACK_MODELS` (default `gemini-3.7-flash,gemini-3.5-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite`).
  - All of these were confirmed with `models.list()` and a probe call on 2026-11-26.
  - `gemini-2.5-flash` is still listed, but it returns 404 "no longer available to new users".
  - The owner's key is on the **free tier**. After a day of testing, 3.8 and 3.7 returned 429 "You exceeded your current quota". The lite models have separate quotas and still answered in about 1.5 s.
  - To check model health, use a throwaway script in `server/` that loads `../.env` and calls each model with a one-word prompt. Delete the script afterwards. The owner's Windows user environment also has an unrelated `GOOGLE_API_KEY`, which makes the SDK print "Both GOOGLE_API_KEY and GEMINI_API_KEY are set". That's harmless, because the key passed explicitly to `GoogleGenAI` wins. `config.ts` loads it with `process.loadEnvFile`, and `npm run dev:server` restarts when `.env` changes. Never read, print or write the key's value; the owner edits `.env` themselves. On Windows, stopping the dev-server task can leave the `tsx` node process holding port 3001. Check which process owns the port before killing it.

Run a single test by name with `npm test -w server -- -t "daylight saving"`, or use `npm run test:watch -w server` while working. There's no linter. Tests live in `server/test/` with their own `tsconfig.json`, because the server's `rootDir: src` would reject them.

## Workspace layout

- `shared/` (`@calendar-ai/shared`): **types only**, in `index.d.ts`, describing the JSON that crosses the API. Import it with `import type` only. It has no runtime code, so it needs no build step, and the server's `tsc` (with `rootDir: src`) accepts it because `.d.ts` files aren't emitted.
- `server/`: ESM with `NodeNext` resolution, so relative imports must end in `.js` even though the files are `.ts`.
- `client/`: a dark theme only. Colours are CSS variables at the top of [client/src/index.css](client/src/index.css), and FullCalendar is themed through its `--fc-*` variables plus a few overrides. Events get a category from `eventKind()` (Team, 1:1, External, Focus, Interview), rendered as an `ev-<kind>` class that sets `--k`. The legend and the event tint both read `--k`. "External" relies on the attendee marked `self: true` (as in Google's API). The font is Inter, loaded from Google Fonts in `index.html`.
- `client/`: forms send times as local ISO with an offset (`toLocalIso` in `format.ts`). Time inputs and display use the browser's zone.
- `client/`: FullCalendar is pinned to the **6.1.x** line, including `@fullcalendar/interaction`. Version 7 (`@fullcalendar/react@7`, `core@7`) is a fresh rewrite, its view plugins such as `timegrid` aren't published for 7, and mixing majors breaks it. Don't let `npm install @fullcalendar/react` pull in 7.

## Decisions already made

- LLM: Gemini via `@google/genai`, with function calling. Check the current model name in Google's docs rather than from memory.
- Calendar access: real Google Calendar (OAuth 2.0 auth-code flow, server-side) **plus** a Demo mode with a seeded in-memory calendar. Reviewers can't sign in to an unverified OAuth app unless they're listed as test users, so they need Demo mode.
- Stack: TypeScript npm-workspaces monorepo (`server` + `client`), with Express 5 on the server and React + Vite + FullCalendar on the client. Also googleapis, zod, Luxon, Vitest, SSE for streamed chat, deployed to Render.
- No database in the MVP: tokens and preferences go in an encrypted httpOnly cookie session, and proposals sit in memory with a TTL.
- Scope: cover as many features as possible, in phases 0–8 (see PLAN.md), each ending in a working, deployable state.

## Architecture rules (keep these when writing code)

- **The LLM handles language; code handles time math.** Free-slot search, overlap detection, ranking, insights and time zone/DST handling belong in pure functions under [server/src/engine/](server/src/engine/), with Vitest tests. Never ask the model to compute dates or availability.
  - Engine times are epoch-millisecond `Interval`s (`[start, end)`). Convert at the edges with `toInterval`; anything about wall-clock time (working hours, lunch, grid alignment) goes through Luxon in the user's `timeZone`.
  - Pipeline: `busyFromEvents` (drops declined events) → `findFreeSlots` (working windows minus buffered, merged busy time, aligned to a local grid) → `rankSlots` (scores plus user-facing `reasons`, preferring different days). `findOverlaps` detects clashes.
  - Engine functions must not read the clock or do I/O. Pass `now` and ranges in, so tests stay deterministic.
- **Two ways to change the calendar, on purpose:**
  1. **The user's own actions** save directly through `POST /api/events`, `PATCH /api/events/:id` and `DELETE /api/events/:id`. These cover clicking an event (`EventDialog`), dragging or resizing it, or dragging across empty time to create one. Inputs are validated with zod (title required, end after start, at most 24 h). A failed drag calls FullCalendar's `revert()` and shows a toast. Attendees can't be edited by hand yet; direct creates have no guests.
  2. **Anything the AI suggests** goes through proposals (below). The AI never calls the event endpoints.
- **Propose → confirm → execute** (AI changes only). Tools may read freely. Every AI write (create, move, delete, RSVP, focus blocks) is returned as a proposal with an idempotency key, and it only runs through the confirm endpoint after the user approves it in the UI.
  - **Editing a card:** `POST /api/proposals/:id/revise` takes a `ProposalEdit` (title, date, start, durationMinutes, timeZone).
    - `ProposalStore.revise` calls the proposal's `Reviser` closure. `planCreate` and `planUpdate` in `tools.ts` attach it, and they're the same functions the AI's tools use, so edits get the same checks and fresh warnings.
    - The reply is a **new** proposal (new ID), and the old one is set to `cancelled`. The client swaps the card with `onChange(newProposal, replacesId)`.
    - Delete proposals can't be edited.
    - Revisions read "now" from the store's injectable clock (`ProposalStore.now`), so tests stay deterministic.
  - `ProposalStore` ([server/src/proposals.ts](server/src/proposals.ts)) holds each proposal with an `apply()` closure that does the write.
    - `confirm(id)` runs it at most once. Concurrent or repeated confirms share the same promise, so the proposal ID is the idempotency key.
    - Cancelled or expired proposals return 409, unknown ones 404, and a throwing `apply()` gives status `failed`.
    - Proposals expire after 10 minutes. The store takes an injectable clock for tests.
  - The `propose_create_event`, `propose_update_event` and `propose_delete_event` tools ([tools.ts](server/src/agent/tools.ts)) never touch the calendar.
    - They compute `warnings` (clashes with own events, busy or unknown attendees, outside working hours), create the proposal, and call `ctx.onProposal`. The agent turns that into an SSE `proposal` event.
    - What they return to the model says "awaiting_user_confirmation".
    - Updates pass the event being moved to `warningsFor` so it doesn't clash with itself.
  - The client renders `ProposalCard`s under the reply. Confirm calls `POST /api/proposals/:id/confirm` and then bumps `calendarVersion` in `App`, which makes `CalendarView` call `refetchEvents()`.
  - Since the AI only sees text history, `ChatPanel.historyText` appends `[Card: … (confirmed by the user)]` notes, and the prompt tells the model to trust only those for "is it booked?".
  - Gemini thinking is set low (`thinkingFor`: `LOW` for Gemini 3, budget 0 for 2.x), because nothing streams until thinking ends.
- **Fixed, backend-owned tools.** The model only requests tools. Each tool's arguments are validated with a zod schema, which also generates the JSON schema sent to Gemini. Tools always act on the signed-in user's session, never on an ID the model supplies.
- **`CalendarProvider` interface** ([server/src/providers/CalendarProvider.ts](server/src/providers/CalendarProvider.ts)) with `DemoCalendarProvider` (built) and `GoogleCalendarProvider` (Phase 4) implementations. Code outside `server/src/providers/` must not know which one is active. Grow the interface as phases need it. Write methods (`createEvent`, `updateEvent`, `deleteEvent`) may only be called from a proposal's `apply()`.
- **The demo week has deliberate problems.** On Wednesday the interview overlaps the vendor demo, there's a back-to-back streak, and the interview has no agenda. Later features (conflict detection, briefing) are demonstrated against these, so keep them when editing the seeds. Seeds are laid out relative to the current week, in the visitor's own time zone (sent when the demo starts).
- **Agent** ([server/src/agent/](server/src/agent/)): `POST /api/chat` takes the full text history plus the browser's time zone (the server is stateless), and streams `ChatStreamEvent`s as SSE (`data: <json>\n\n`). The client reads them with `fetch` + a stream reader, because `EventSource` can't POST.
  - The loop in `agent.ts` uses `generateContentStream`. It runs up to `MAX_STEPS` model→tool rounds and sends the model's `parts` back **unchanged**, because Gemini needs its thought signatures returned. The tool calls of a turn aren't kept in the history sent next time; only the text is.
  - Overload handling, in `openStream`. Gemini 3.8 and 3.7 were often returning 503 "high demand" or hanging during development.
    - The SDK client gets one quick retry and a 45 s timeout. Its default of 5 attempts with backoff up to 60 s hung the chat for over 90 s.
    - Each model must produce its **first chunk** within 12 s (30 s for the last model), or it's abandoned. Once text flows, there's no deadline.
    - On 429/500/503/504 or a timeout, the next model is tried and a "trying a backup model" status is emitted.
    - A failed model is skipped for 2 minutes (`coolingUntil`), so later messages go straight to the working one.
    - The rest of a turn stays on the model that worked, because thought signatures don't carry over between models.
  - Tools (`tools.ts`) are built with `defineTool`: one zod schema becomes the JSON schema (`z.toJSONSchema(…, { io: "input" })`, so fields with defaults stay optional) and validates the model's arguments. Tools return plain objects; on a problem they return `{ error }` for the model to recover from, and they don't throw. Names are resolved with `provider.findPeople`, and an unknown or ambiguous name returns an error asking the user, rather than a guess.
  - `prompt.ts` gives the model a ready-made weekday→date table, so relative dates are looked up rather than calculated.
- **Sessions and workspaces** ([session.ts](server/src/session.ts), [workspaces.ts](server/src/workspaces.ts)):
  - The `calai_session` cookie is encrypted with iron-session, httpOnly, `sameSite: lax` (so it survives the redirect back from Google), and `secure` only in production. It holds `{ id, mode, timeZone }` and, in Part B, the Google tokens. No calendar data goes in it.
  - `Workspaces` maps the session ID to `{ provider, proposals }` in memory. Each demo visitor gets their own `DemoCalendarProvider` in their own zone, and proposals are scoped to the session. Idle workspaces are dropped after 2 h and rebuilt on demand, so a restart gives demo visitors a fresh week.
  - `requireWorkspace` guards `/api/events`, `/api/chat` and `/api/proposals` (401 without a session) and puts the workspace on `res.locals.workspace`. The client's `setUnauthorizedHandler` sends any 401 back to the welcome screen.
  - Endpoints: `GET /api/session`, `POST /api/session/demo { timeZone }` (always starts a fresh demo) and `POST /api/session/logout`.
  - `SESSION_SECRET` (32+ chars) is required when `NODE_ENV=production`. In development a random one is generated per start, which signs everyone out on restart.
- **Google sign-in** ([googleAuth.ts](server/src/googleAuth.ts); routes in `index.ts`). Google Cloud project `calendar-ai-515909`:
  - The consent screen is External in testing mode. The only test user is the owner's Gmail.
  - The OAuth client is "CALENDAR.ai local dev", with redirect URIs `http://localhost:5173/api/auth/google/callback` and `http://localhost:3001/api/auth/google/callback`. A deployed URL must be added there too.
  - Scopes: openid, email, profile, `calendar.events`, `calendar.freebusy`. None are restricted.
  - `GET /api/auth/google?timeZone=…` stores a random `oauthState` in the session and redirects with `access_type=offline` and `prompt=consent`, so a refresh token is always returned.
  - The callback checks `state`, exchanges the code, checks that `calendar.events` was granted (users can untick it), verifies the ID token for email and name, and stores only `{ refreshToken, email, name }` in the cookie. Access tokens live in the in-memory `OAuth2` client and refresh themselves.
  - Failures redirect to `/?auth_error=denied|scopes|failed`, which `Welcome` shows.
  - The redirect URI is built from the request host, so it works through the Vite proxy. Production sets `trust proxy` so the scheme is https.
  - Use `auth` and `calendar` from `@googleapis/calendar`, not a separate `google-auth-library` install, so the OAuth client type matches.
- **GoogleCalendarProvider** ([providers/GoogleCalendarProvider.ts](server/src/providers/GoogleCalendarProvider.ts)) works on the primary calendar.
  - `fromGoogleEvent` drops cancelled and all-day events (no all-day row yet) and meeting rooms.
  - `findPeople` takes an exact email, or matches names among attendees from the last 60 and next 30 days. There's no contacts scope.
  - `getBusy` uses `freebusy.query`. Calendars it can't see are left out, meaning their availability is unknown.
  - Writes use `sendUpdates: "all"`, so **confirming a card emails real invitations** (inserts with no guests use "none").
  - Errors with 401 or `invalid_grant` become `CalendarAuthError`. The Express error handler then ends the session and returns 401, so the client goes back to the welcome screen.
  - It's tested against a fake API in `server/test/google.test.ts`.
- **Briefing and insights need no AI call** ([briefing.ts](server/src/briefing.ts), [insights.ts](server/src/insights.ts), engine `day.ts` and `insights.ts`). They stay instant and free, and they keep working when Gemini is down.
  - `analyzeDay` computes meetings, free blocks, back-to-back streaks (3+ meetings with gaps of 5 min or less), agenda-less meetings (group meetings over 15 min) and pending invites.
  - `briefingDay` picks today, or the next working day once today's hours are over.
  - `categorize()` in `engine/categories.ts` mirrors the client's `eventKind()`. Change both together.
  - The client's briefing buttons send prompts that **name the exact items and dates**. "This week" alone made Gemini skip next week's clash.
- **More AI tools:**
  - `suggest_conflict_fixes` (`moveCost`): an unanswered invite gets declined first, then the meeting with the fewest people moves. External meetings are kept.
  - `propose_rsvp` uses provider `respond()`. In Google mode it patches the attendee entry with `sendUpdates: "none"`.
  - `get_insights`.
  - `propose_focus_blocks` uses `planFocusBlocks`: the earliest fitting block per day, on the :00/:30 grid, at least 60 and at most 120 min.
  - `propose_move_events` handles bulk moves. It reserves each chosen slot, so moved events can't collide. That's why the prompt says to use it rather than repeated `propose_update_event` calls.
- **Demo data:** two pending invitations. This Thursday's all-hands, and next Tuesday's "Partner sync: Acme" which clashes with Sprint planning. Seeds use `weeks: "this" | "next" | "both"`. Hand-worked test expectations depend on the seed times, so re-run tests after editing seeds.
- **Rate limits** ([rateLimit.ts](server/src/rateLimit.ts), fixed window, in memory):
  - chat: per session and per IP
  - writes: per session, for non-GET requests under `/api/events` and `/api/proposals`
  - demo starts: per IP
  - a `MAX_WORKSPACES` cap
  - Limits return 429 with `Retry-After`, and they're configurable via env (see README).
- **Charts and colours:** the category colours are the dataviz reference palette's dark-mode steps, validated (lightness band 0.48–0.67, colour-blind separation, contrast). Re-run the dataviz `validate_palette.js` before changing them. Don't stack the team and focus colours next to each other: they fail the normal-vision floor. Event text uses neutral ink, not the category colour.
- **Deploy:** [render.yaml](render.yaml) defines one free web service with `NODE_ENV=production` and a Render-generated `SESSION_SECRET`. The API keys are `sync: false`, entered in the dashboard. A deployed URL needs its own redirect URI in the OAuth client. A local production run was verified on port 3099 (Secure, HttpOnly, SameSite=Lax cookie).
- **API inputs are validated with zod** at the route (see the `/api/events` query schema), and errors come back as `{ error }` (`ApiError` in shared).
- In production Express serves the built client, so there's one process and one origin.

## Git

- The owner wants a readable commit history. Commit each completed piece of work (a feature, a fix, a phase step) as its own commit once type-checking and tests pass. Don't batch everything into one commit at the end.
- Use Conventional Commits with a scope, e.g. `feat(server): …`, `feat(client): …`, `fix(agent): …`, `test: …`, `docs: …`. Explain in the body why the change was made, not only what changed.
- No Claude co-author line in commits.
- Before committing, check that `.env` is still ignored and that no API key text appears in staged files.
- Remote: `origin` = github.com/anandprabhat15/CALENDAR.ai, a **public** repo created 2026-11-26. Anything pushed is world-readable, so scan staged changes for secrets first. Push when the owner asks.
- Push over SSH from Git Bash with `GIT_SSH_COMMAND="ssh -i /c/Users/Asus/.ssh/id_ed25519 -o IdentitiesOnly=yes" git push`.

## Working with the owner

The owner is learning. Explain each concept before writing its code, and build phase by phase. Google Cloud console setup (OAuth client, Calendar API, test users) and the Gemini API key are done by the owner; Claude can't sign in for them.
