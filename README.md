<div align="center">

# CALENDAR.ai

**An AI-native calendar for business users. Say what you need; the calendar finds the time, prepares the change, and waits for your OK.**

![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-5fa04e?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=black)
![Gemini](https://img.shields.io/badge/Gemini-function%20calling-8e75ff?logo=googlegemini&logoColor=white)
![Tests](https://img.shields.io/badge/tests-42%20passing-2dd4bf)

![CALENDAR.ai: week view with the assistant proposing to move a meeting](docs/screenshot.jpg)

</div>

---

## The idea

Built for a case study: *"You are an SDE at Google Calendar. Reimagine the calendar from a business user's perspective. In the world of AI, the calendar can 10× the value it offers."*

Today a calendar is a grid you maintain by hand. A business user spends their time on the back-and-forth around it: finding a slot that works for three people, untangling double bookings, moving meetings when plans change. CALENDAR.ai flips that: **you state the intent, the calendar does the work, and nothing changes until you confirm.**

> "Find 30 minutes with Priya and Rahul next week"
> → *Mon 30 Nov 10:00 (earliest available day, keeps lunch free), Tue 1 Dec 10:00, Wed 2 Dec 11:00*
>
> "Book the first one" → a card with the event, any warnings, and **Confirm / Edit / Cancel**

## Features

- **Natural-language scheduling.** Finds times when you *and your attendees* are free, inside working hours, and ranks the best three with plain reasons ("free time before and after", "keeps lunch free").
- **Conflict detection.** "Do I have any conflicts this week?" finds double bookings.
- **Book, move, rename, delete by chat**, always as a **proposal card**. Each card lists what will change and warns about clashes, busy attendees and out-of-hours times. The calendar only changes when you press Confirm.
- **Edit a card before confirming.** Change the title, date, time or length; the server re-checks the edited version and refreshes the warnings.
- **Direct manipulation.** Click an event to edit or delete it, drag to move, drag the edge to resize, drag across empty time to create.
- **Resilient AI.** When a Gemini model is overloaded or out of quota, the server fails fast and falls back to the next model, then skips the failing one for a while.
- **Demo calendar.** A realistic week (with deliberate problems to solve) so anyone can try it without a Google account.

## How it works

```mermaid
flowchart LR
    subgraph Browser["Browser (React + FullCalendar)"]
        Grid["Week grid"]
        Chat["Assistant panel"]
        Cards["Proposal cards"]
    end
    subgraph Server["Node.js server (Express 5)"]
        Agent["Agent loop<br/>(Gemini function calling)"]
        Tools["Typed tools<br/>(zod-validated)"]
        Engine["Scheduling engine<br/>(pure functions)"]
        Store["Proposal store<br/>(idempotent confirm)"]
        Provider["CalendarProvider<br/>(demo · Google next)"]
    end
    Gemini[("Gemini API")]

    Chat -- "POST /api/chat (SSE stream)" --> Agent
    Agent <--> Gemini
    Agent --> Tools
    Tools --> Engine
    Tools --> Store
    Tools --> Provider
    Cards -- "confirm / edit / cancel" --> Store
    Store -- "apply once" --> Provider
    Grid -- "REST: your own edits" --> Provider
```

Four design rules carry the system:

1. **The LLM handles language; code handles time math.** Gemini turns "next week, not before 11" into parameters. Merging busy time, working hours in the user's time zone (daylight-saving safe), free slots and ranking are pure, unit-tested functions. The model never calculates dates or availability, which is where LLMs make confident mistakes.
2. **Propose → confirm → execute.** The AI can read freely, but every write it suggests becomes a proposal. Confirming is **idempotent** (the proposal ID is the key), so a double click or retry still changes the calendar once. Proposals expire after 10 minutes, so a stale card can't book an old slot.
3. **Fixed, backend-owned tools.** The model can only *request* tools such as `find_free_slots` or `propose_create_event`. One zod schema per tool generates the JSON schema Gemini sees *and* validates the arguments it sends back. Unknown or ambiguous names make the assistant ask instead of guess.
4. **Provider adapter.** The rest of the app talks to a `CalendarProvider` interface: today an in-memory demo calendar, next the Google Calendar API, with no other code changes.

A detail worth noting: the system prompt hands the model a ready-made weekday→date table, so "next Thursday" becomes a lookup rather than arithmetic.

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (strict), npm workspaces | One language end to end; `shared` types keep client and server in agreement |
| Server | Node.js 22, Express 5 | I/O-heavy work (Gemini, calendar API); async errors handled by Express 5 |
| AI | Gemini via `@google/genai` | Function calling, streaming, and a fit for a Google Calendar brief |
| Validation | zod | Validates untrusted model output and generates tool schemas |
| Time | Luxon | Time-zone and DST-correct date math |
| Client | React 19, Vite, FullCalendar 6 | Mature week grid with drag/resize, fast dev loop |
| Streaming | Server-Sent Events | Token-by-token replies over plain HTTP |
| Tests | Vitest | Fast, TypeScript-native tests for the engine, tools and proposals |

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

Open <http://localhost:5173> and try one of the suggested questions.

| Command | What it does |
|---|---|
| `npm test` | Runs the 42 tests (engine, tools, proposals, sessions) |
| `npm run typecheck` | Type-checks server, tests and client |
| `npm run build` then `npm start` | Production build; one process serves the API and the app |

Optional settings in `.env`: `GEMINI_MODEL` and `GEMINI_FALLBACK_MODELS` (comma-separated), `PORT`, and `SESSION_SECRET` (32+ characters; required in production, otherwise a random one is used and sessions end when the server restarts).

## Project structure

```
shared/index.d.ts            API types used by both sides
server/src/
  engine/                    scheduling engine: intervals, working hours, slots, ranking, overlaps
  agent/                     Gemini loop, tools, system prompt
  providers/                 CalendarProvider interface + demo calendar
  proposals.ts               proposal store (confirm once, expire, revise)
  index.ts                   REST + SSE endpoints
server/test/                 Vitest suites
client/src/components/       CalendarView, EventDialog, ChatPanel, ProposalCard
docs/PLAN.md                 product thesis, architecture and phase plan
```

## Status and roadmap

- [x] Demo calendar and dark week view with colour-coded event types
- [x] Scheduling engine with time-zone and daylight-saving tests
- [x] Streaming Gemini assistant with read tools and model fallback
- [x] Proposal cards: book, move, delete, edit before confirming
- [x] Direct editing in the grid
- [x] Welcome screen and encrypted sessions: one demo calendar per visitor, in their own time zone
- [ ] Google sign-in and the real Google Calendar (OAuth 2.0)
- [ ] Daily briefing and conflict resolution suggestions
- [ ] Time insights and focus-time protection
- [ ] Bulk changes ("move all my Friday 1:1s"), voice input
- [ ] Hosted demo

## Known limitations

- **Demo calendars live in memory.** Each visitor gets their own, but it resets when the server restarts or after two idle hours.
- **Gemini's free tier has quotas.** When the main models are overloaded or out of quota, the first reply can take a while as the server falls back to lighter models; later replies are faster because failing models are skipped.
- **Guests can't be edited by hand yet**; ask the assistant to book with people.

## Author

Built by [Anand Prabhat](https://github.com/anandprabhat15).
