# CALENDAR.ai: thought process

**Brief.** *You are an SDE at Google Calendar, tasked to reimagine the calendar experience from a business user's perspective. In the world of AI, Google Calendar can 10× the value it offers. Build an AI-native app which manages the user's Google Calendar. Output: a working prototype and the thought process.*

This document explains how I read that brief, what I chose to build and why, the rules the system is built on, the trade-offs I made, and what I would do next. The prototype is in this repository; the README covers running it.

---

## 1. How I read the brief

"AI-native" is the key phrase. Adding a chatbot next to the existing grid is AI-*assisted*: the user still does the work, the AI just answers questions. An AI-native calendar changes who does the work:

> **Today:** the user maintains a grid. They find slots, juggle clashes, chase replies and protect their own time by hand.
> **AI-native:** the user states intent ("30 minutes with Priya and Rahul next week, not before 11"). The calendar finds the time, prepares the change, explains it, and waits for an OK.

The "10×" is therefore not a feature count. It is the time and attention a business user gets back from the coordination work around meetings, which is where most calendar time actually goes.

The second half of the brief, "manages the user's Google Calendar", sets a hard constraint: this has to work on a real calendar, with real people's time. That makes **trust** the central design problem. An assistant that can move a customer meeting by mistake is worse than no assistant.

## 2. Who it is for

I designed around three business users. These are working assumptions drawn from common patterns, not interview research, and validating them would be the first step in a real project.

| Persona | Day looks like | Biggest pain | What helps most |
|---|---|---|---|
| **Team lead / PM** | 15–25 meetings a week, 1:1s, rituals, cross-team syncs | Scheduling back-and-forth; back-to-back days | NL scheduling, bulk moves, back-to-back warnings |
| **Customer-facing (sales, success)** | External calls that must not move | Double bookings, invitations piling up | Conflict fixes that protect customer meetings, RSVP help |
| **Maker (engineer, designer)** | Few meetings, needs long focus blocks | Fragmented days, no deep-work time | Focus-time protection, insights on where time goes |

The demo calendar is a realistic week for the first persona, with deliberate problems to solve: a double booking, a run of back-to-back meetings, a meeting with no agenda, and unanswered invitations (one of which clashes).

## 3. The problems, and what each feature does about them

| Pain | Feature in the prototype |
|---|---|
| Finding a time that works for several people | **Natural-language scheduling.** The AI turns the request into parameters; the engine checks everyone's free/busy and returns the best three options with plain reasons ("keeps lunch free", "free time before and after"). |
| Clashes discovered too late | **Daily briefing** flags clashes in the next 7 days. **Conflict fixes** decide which event should give way and where it can go. |
| "Did I reply to that?" | Unanswered invitations are drawn outlined in the grid, listed in the briefing, and answered through **RSVP cards**. |
| Days that are all meetings | **Insights** (meeting vs focus vs free time per day, time by type, back-to-back runs) and **focus-time protection** that books focus blocks in the earliest free stretches. |
| Plans change and many things must move | **Bulk moves** ("move all my Friday 1:1s to Monday afternoon") that never stack the moved meetings on each other. |
| Typing is slow | **Voice input** using the browser's built-in speech recognition. |

I prioritised in that order: scheduling first (the most frequent, most painful task), then the safety loop around changes, then the proactive features (briefing, conflicts, invitations), then analytics, then convenience.

## 4. Design principles

Five rules carry the system. Each exists because of a specific way AI calendar assistants go wrong.

**1. The LLM handles language; code handles time.**
LLMs produce confident, plausible and wrong answers to date arithmetic, time zones and overlaps. So the model never calculates availability. It translates "next week, not before 11" into structured parameters, and pure, unit-tested functions do the rest: merging busy time, building working hours in the user's time zone (daylight-saving safe), finding and ranking slots. Even the prompt follows the rule: it contains a ready-made weekday→date table, so "next Thursday" is a lookup rather than a calculation.

**2. Propose → confirm → execute.**
The AI can read freely, but every change it suggests becomes a **proposal card**: what will change, plus warnings (clashes, busy attendees, outside working hours). Nothing changes until the user presses Confirm. Cards can be edited before confirming, and the server re-checks the edited version. Confirming is **idempotent**: the proposal ID is the key, so a double click or a retried request still changes the calendar once. Cards expire after 10 minutes, so a stale card can't book an old slot. The user's *own* drags and edits save directly, because they are already the user's decision.

**3. Fixed, backend-owned tools.**
The model can only *request* one of a small set of typed tools (`find_free_slots`, `propose_move_events`, …). One schema per tool both generates what the model sees and validates what it sends back. Unknown or ambiguous names make the assistant ask instead of guess. Tools always act on the signed-in user's own calendar.

**4. One interface, two calendars.**
The app talks to a `CalendarProvider` interface. A seeded demo calendar (one per visitor, in their own time zone) lets anyone try it without a Google account; the Google provider uses the real Calendar API. Everything above the interface is shared.

**5. Fail soft.**
Free-tier AI is unreliable: during development the main models regularly returned "overloaded" or "quota exceeded", or simply hung. The server retries once, gives each model a deadline to *start* answering, falls back through a chain of models, and skips a failing model for two minutes. The briefing and insights don't use the AI at all, so the core of the product keeps working when the AI doesn't.

## 5. Architecture

```
Browser (React + FullCalendar)
  Week grid  ·  Assistant (chat, cards, briefing, voice)  ·  Insights
        │ REST + Server-Sent Events (streamed replies)
Node.js server (Express 5)
  ├─ Sessions      encrypted cookie; one workspace per visitor
  ├─ Agent loop    Gemini function calling → typed tools → proposals
  ├─ Engine        pure functions: slots, ranking, overlaps, day analysis, insights, focus planning
  ├─ Proposals     confirm once, expire, revise
  └─ Providers     Demo calendar | Google Calendar API (OAuth 2.0)
```

**A scheduling request, end to end:** the user types a request → the server streams it to Gemini with the tool list → Gemini calls `find_free_slots` → the server resolves names to people, fetches everyone's free/busy, and the engine ranks the options → Gemini explains them → the user says "book the first" → Gemini calls `propose_create_event` → a card appears → the user confirms → the server applies it once and the grid refreshes. On the next turn, the chat history records the card's outcome, so the assistant knows what was actually booked.

## 6. Key decisions and trade-offs

| Decision | Why | Cost / what I'd revisit |
|---|---|---|
| **Gemini** as the model | Fits a Google Calendar brief; function calling and streaming; free tier for a prototype | Free-tier quotas and overload. Mitigated by the fallback chain; a paid tier for real use |
| **Deterministic briefing and insights** | Instant, free, always correct, works when the AI is down | Less "natural" wording than an LLM summary; the AI is one click away for follow-ups |
| **No database** | Session in an encrypted cookie; demo data and proposals in memory | Demo data resets on restart; real users' data lives in Google Calendar anyway |
| **Stateless chat** (client sends the text history) | Simple, no server-side conversation store | Tool calls aren't kept between turns; card outcomes are written into the history to compensate |
| **One card per change** (+ "Confirm all") | Each change can be checked, edited or rejected on its own | More clicks for large batches |
| **Invitations sent on confirm** (Google mode) | Behaves like a real calendar | Real emails go out, so the card makes the change explicit first |
| **FullCalendar** for the grid | Mature week view with drag and resize; time went into the AI | Version 7 is a fresh rewrite; pinned to 6.1.x |
| **All-day events not shown yet** | The time grid has no all-day row | Out-of-office days don't block scheduling yet |

## 7. Trust, safety and privacy

- **No silent writes.** The AI cannot change the calendar; only a confirmed card can, and only once.
- **Prompt injection.** Event titles and descriptions come from *other people* and reach the model. Someone could write instructions into an invitation. The worst it can do is make the assistant *propose* something odd, which the user sees and rejects. The model never acts on its own.
- **Minimal Google permissions.** Events (read/write) and free/busy only. No contacts, no full calendar control, nothing in Google's "restricted" tier. If the user unticks calendar access on the consent screen, the app explains why it needs it instead of failing.
- **Tokens.** Only the refresh token, name and email go into the encrypted, httpOnly cookie; access tokens stay in server memory. A revoked sign-in ends the session cleanly.
- **Abuse limits.** Chat, writes and demo starts are rate-limited, because a public demo spends a real AI quota.

## 8. Quality

- **65 automated tests** cover the parts where bugs would be silent: slot finding and ranking (including daylight-saving changes in both directions), overlaps and back-to-back detection, the briefing, focus planning, bulk moves that must not collide, proposals (idempotency, expiry, revisions), sessions, rate limits, and the Google provider against a fake API.
- **Expected values were worked out by hand** before running the tests. Twice the code was right and my hand calculation was wrong; the test comments record why, which documents the ranking rules too.
- **Live checks** against Gemini and in the browser for each feature: scheduling, booking, editing cards, conflict fixes, RSVPs, focus blocks, bulk moves.
- **Charts** use a colour palette checked with a validator for colour-blind separation, lightness on the dark background, and contrast.

What's missing is an **evaluation suite for the AI itself**: a fixed set of requests ("find time with…", "move all…", "fix my clashes") with the expected tool calls, run against each model and prompt change. That is the next quality investment.

## 9. How I would measure success

| Metric | Why it matters |
|---|---|
| Time from request to confirmed booking | The core "10×" claim for scheduling |
| Proposal acceptance rate (confirmed vs cancelled vs edited) | Whether the AI's suggestions are actually good |
| Clashes resolved before the day they happen | Proactive value of the briefing |
| Focus hours per week vs goal | Whether the product protects time, not just fills it |
| Share of requests answered without fallback models | AI reliability and cost |

## 10. What I would build next

1. **AI evaluation suite** (above), then use it to tune prompts and choose models.
2. **Preferences**: working hours, lunch, focus goal, buffer between meetings. The engine already takes these as inputs; they need a settings screen and storage.
3. **All-day events and out-of-office** in the grid and in scheduling.
4. **Meeting preparation**: pull the agenda, last meeting's notes and related documents into the briefing (Drive and Gmail, with explicit permission).
5. **Proactive nudges**: "Your Thursday is back-to-back from 1 to 5. Shall I move the design critique?"
6. **Organisation-wide free/busy** for Google Workspace users, which makes multi-person scheduling far more accurate than a personal account allows.
7. **Production hardening**: Google OAuth verification, a shared store for sessions and rate limits across instances, observability.

## 11. Known limitations

- Google sign-in runs in testing mode: only listed test users can sign in until the app is verified.
- Without Google Workspace, other people's availability is only known if they share their calendar; the assistant says when availability is unknown.
- All-day events aren't shown or considered yet.
- On Gemini's free tier, the first reply after a quiet spell can be slow while the server falls back to an available model.
