<div align="center">

# CALENDAR.ai

**An AI-native calendar for business users. Say what you need; the calendar finds the time, prepares the change, and waits for your OK.**

![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-5fa04e?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=black)
![Gemini](https://img.shields.io/badge/Gemini-function%20calling-8e75ff?logo=googlegemini&logoColor=white)
![Google Calendar](https://img.shields.io/badge/Google%20Calendar-API%20v3-4285f4?logo=googlecalendar&logoColor=white)
![Tests](https://img.shields.io/badge/tests-65%20passing-2dd4bf)

![CALENDAR.ai: week view with focus blocks the assistant booked, and the Insights tab](docs/screenshot.jpg)

### [Live demo: calendar-ai-ini8.onrender.com](https://calendar-ai-ini8.onrender.com)

<sub>Choose “Try the demo calendar”. Hosted on Render's free plan: after a quiet spell the first load can take up to a minute.</sub>

**[Read the thought process →](docs/THOUGHT_PROCESS.md)** · **[Presentation (PDF) →](docs/CALENDAR.ai-Thought-Process.pdf)**

</div>

---

## The idea

Built for a case study: *"You are an SDE at Google Calendar. Reimagine the calendar from a business user's perspective. In the world of AI, the calendar can 10× the value it offers. Build an AI-native app which manages the user's Google Calendar."*

Today a calendar is a grid you maintain by hand. A business user's time goes into the work around it: finding a slot that suits three people, untangling double bookings, chasing invitations, moving meetings when plans change, defending time to actually work. CALENDAR.ai flips that: **you state the intent, the calendar does the work, and nothing changes until you confirm.**

> "Find 30 minutes with Priya and Rahul next week"
> → *Mon 30 Nov 10:00 (earliest available day, keeps lunch free), Tue 1 Dec 10:00, Wed 2 Dec 11:00*
>
> "Book the first one" → a card with the event, any warnings, and **Confirm / Edit / Cancel**

## Features

**Ask in plain language (or by voice)**
- **Find time** with any number of people: checks everyone's free/busy inside working hours and ranks the best three options with reasons.
- **Book, move, rename, delete, reply to invitations**, always as a **proposal card** that lists the change and warns about clashes, busy attendees and out-of-hours times. Nothing changes until you confirm; cards can be edited first.
- **Bulk moves**: "move all my Friday 1:1s to Monday afternoon" plans every move together, so moved meetings never land on each other. "Confirm all" applies them.
- **Voice input** through the browser's built-in speech recognition.

**Proactive, without spending AI quota**
- **Daily briefing**: today's load, free time, back-to-back runs, meetings with no agenda, plus clashes and unanswered invitations in the next 7 days, with one-click hand-off to the assistant.
- **Conflict fixes**: decides which event should give way (decline an unanswered invitation first, never move a customer meeting first) and where it can go.
- **Insights**: meeting vs focus vs free time per day, time by meeting type, back-to-back runs, busiest day.
- **Focus-time protection**: books focus blocks in the earliest free stretches to reach a daily goal.

**A real calendar**
- **Sign in with Google** to work on your own Google Calendar, or **try the demo**: a realistic week of your own, in your time zone, no account needed.
- **Direct editing**: click an event to edit or delete it, drag to move, drag the edge to resize, drag across empty time to create.

| Fixing a clash | Protecting focus time | Daily briefing |
|---|---|---|
| ![The assistant suggests declining an unanswered invitation that clashes with sprint planning](docs/conflict-fix.png) | ![Two focus-time cards with Confirm all](docs/focus-cards.png) | ![Week view with the daily briefing](docs/briefing.jpg) |

## How it works

```mermaid
flowchart LR
    subgraph Browser["Browser (React + FullCalendar)"]
        Grid["Week grid"]
        Chat["Assistant · briefing · voice"]
        Insights["Insights"]
        Cards["Proposal cards"]
    end
    subgraph Server["Node.js server (Express 5)"]
        Agent["Agent loop<br/>(Gemini function calling)"]
        Tools["Typed tools<br/>(zod-validated)"]
        Engine["Engine<br/>(pure functions)"]
        Store["Proposal store<br/>(idempotent confirm)"]
        Provider["CalendarProvider<br/>(demo · Google)"]
    end
    Gemini[("Gemini API")]
    Google[("Google Calendar API")]

    Chat -- "POST /api/chat (SSE stream)" --> Agent
    Agent <--> Gemini
    Agent --> Tools
    Tools --> Engine
    Tools --> Store
    Tools --> Provider
    Insights -- "briefing / insights (no AI)" --> Engine
    Cards -- "confirm / edit / cancel" --> Store
    Store -- "apply once" --> Provider
    Grid -- "REST: your own edits" --> Provider
    Provider <--> Google
```

Five design rules carry the system (the [thought process](docs/THOUGHT_PROCESS.md) explains each):

1. **The LLM handles language; code handles time.** Gemini turns "next week, not before 11" into parameters. Busy-time merging, working hours in the user's time zone (daylight-saving safe), slot finding and ranking are pure, unit-tested functions. Even the prompt contains a ready-made weekday→date table, so "next Thursday" is a lookup.
2. **Propose → confirm → execute.** The AI can read freely; every change it suggests is a card. Confirming is idempotent (the proposal ID is the key), cards expire after 10 minutes, and edited cards are re-checked.
3. **Fixed, backend-owned tools.** One zod schema per tool generates what Gemini sees and validates what it sends back. Unknown or ambiguous names make the assistant ask instead of guess.
4. **One interface, two calendars.** A `CalendarProvider` interface with a per-visitor demo calendar and the Google Calendar API behind it.
5. **Fail soft.** Overloaded or rate-limited models trigger a fast retry, a first-reply deadline, a fallback chain and a short cooldown. The briefing and insights don't use the AI at all.

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (strict), npm workspaces | One language end to end; `shared` types keep client and server in agreement |
| Server | Node.js 22, Express 5 | I/O-heavy work (Gemini, Calendar API); async errors handled by Express 5 |
| AI | Gemini via `@google/genai` | Function calling, streaming, and a fit for a Google Calendar brief |
| Calendar | `@googleapis/calendar` (OAuth 2.0, Calendar API v3) | Official client; refreshes access tokens itself |
| Sessions | iron-session | Encrypted, httpOnly cookie; no database needed |
| Validation | zod | Validates untrusted model output and generates tool schemas |
| Time | Luxon | Time-zone and daylight-saving-correct date math |
| Client | React 19, Vite, FullCalendar 6 | Mature week grid with drag and resize |
| Streaming | Server-Sent Events | Token-by-token replies over plain HTTP |
| Tests | Vitest | 65 tests for the engine, tools, proposals, sessions, Google provider and rate limits |

## Getting started

**Requirements:** Node.js 22 and a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) (the free tier works).

```bash
git clone https://github.com/anandprabhat15/CALENDAR.ai.git
cd CALENDAR.ai
npm install
cp .env.example .env        # then paste your key after GEMINI_API_KEY=

npm run dev:server          # terminal 1: API on http://localhost:3001
npm run dev:client          # terminal 2: app on http://localhost:5173
```

Open <http://localhost:5173>, choose **Try the demo calendar**, and use the briefing or a suggested question.

| Command | What it does |
|---|---|
| `npm test` | Runs the 65 tests |
| `npm run typecheck` | Type-checks server, tests and client |
| `npm run build` then `npm start` | Production build; one process serves the API and the app |

### Sign in with Google (optional)

1. In [Google Cloud console](https://console.cloud.google.com), create a project and enable the **Google Calendar API**.
2. Configure the **OAuth consent screen** (External, testing mode) and add yourself as a **test user**. Scopes: `openid`, `email`, `profile`, `calendar.events`, `calendar.freebusy`.
3. Create an **OAuth client** of type *Web application* with redirect URIs `http://localhost:5173/api/auth/google/callback` and `http://localhost:3001/api/auth/google/callback`.
4. Put the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The welcome screen's **Sign in with Google** button appears.

In Google mode, confirming a card with guests sends them real invitations, just as Google Calendar does.

### Settings

All optional, in `.env`:

| Variable | Default | Purpose |
|---|---|---|
| `GEMINI_MODEL` | `gemini-3.8-flash` | Main model |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.7-flash,gemini-3.5-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite` | Tried in order when a model is overloaded or out of quota |
| `SESSION_SECRET` | random per start | Encrypts the session cookie; required (32+ characters) in production |
| `CHAT_LIMIT_PER_SESSION` / `CHAT_LIMIT_PER_IP` | 20 / 60 per 10 min | Protects the AI quota |
| `WRITE_LIMIT_PER_SESSION` | 120 per min | Calendar changes |
| `DEMO_STARTS_PER_IP` / `MAX_WORKSPACES` | 10 per min / 2000 | Protects server memory |
| `PORT` | 3001 | Server port |

### Deploy

[`render.yaml`](render.yaml) deploys a single free [Render](https://render.com) web service: in Render choose **New → Blueprint**, select this repository, and enter `GEMINI_API_KEY` (and optionally the Google client ID and secret) when asked. Render generates `SESSION_SECRET`. For Google sign-in on the deployed URL, add `https://<your-app>.onrender.com/api/auth/google/callback` to the OAuth client's redirect URIs. On the free plan the service sleeps when idle, so the first visit can take up to a minute.

## Project structure

```
shared/index.d.ts            API types used by both sides
server/src/
  engine/                    pure functions: slots, ranking, overlaps, day analysis, insights, focus planning
  agent/                     Gemini loop, tools, system prompt
  providers/                 CalendarProvider interface, demo calendar, Google Calendar
  briefing.ts, insights.ts   briefing and weekly insights (no AI)
  proposals.ts               proposal store (confirm once, expire, revise)
  session.ts, workspaces.ts  encrypted session, one workspace per visitor
  index.ts                   REST + SSE endpoints, Google sign-in, rate limits
server/test/                 Vitest suites
client/src/components/       CalendarView, EventDialog, AssistantPane, ChatPanel, ProposalCard, BriefingCard, InsightsPanel
docs/                        THOUGHT_PROCESS.md, PLAN.md, screenshots
```

## Status and roadmap

- [x] Demo calendar and dark week view with colour-coded event types
- [x] Scheduling engine with time-zone and daylight-saving tests
- [x] Streaming Gemini assistant with typed tools and model fallback
- [x] Proposal cards: book, move, delete, RSVP, edit before confirming, confirm all
- [x] Direct editing in the grid
- [x] Sessions: one demo calendar per visitor, in their own time zone
- [x] Sign in with Google and the Google Calendar provider
- [x] Daily briefing, conflict fixes, invitation replies
- [x] Insights and focus-time protection
- [x] Bulk moves and voice input
- [x] Rate limits and a Render blueprint
- [ ] AI evaluation suite (fixed requests with expected tool calls)
- [ ] Preferences screen (working hours, lunch, focus goal, buffers)
- [ ] All-day events and out-of-office
- [ ] Meeting preparation from Docs and Gmail

## Known limitations

- **Google sign-in is in testing mode**: only listed test users can sign in until the app is verified by Google.
- **Other people's availability** is only visible if they share their calendar with you (or you're in the same Google Workspace); the assistant says when it's unknown.
- **All-day events** aren't shown or considered yet.
- **Demo calendars live in memory**: each visitor gets their own, reset when the server restarts or after two idle hours.
- **Gemini's free tier has quotas**: after a quiet spell, the first reply can be slow while the server falls back to an available model.

## Author

Built by [Anand Prabhat](https://github.com/anandprabhat15).
