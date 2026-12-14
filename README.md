# RSVP Atelier — Basil & Brass Events

Upload a guest list, and RSVP Atelier invites every guest once, reads replies written in their own words, sends reminders and at most one clarification, seats VIPs first, and emails the host one **Final headcount** with a dietary summary when the RSVP window closes. It never contacts the caterer.

- **Gemini reads replies. Deterministic code makes every decision** (status, seats, emails, closure).
- **Demo mode** (public, no login): upload any valid XLSX, use a simulated inbox and outbox, type any guest reply, and fast-forward a virtual clock. It never sends real email.
- **Live mode** (the default when email is configured): uploading a valid workbook immediately emails every guest in it — no login, no key, no extra click. A broken workbook emails the host the problems and nothing goes to guests. Abuse limits: 150 guests per event and 30 live uploads per day (`MAX_LIVE_GUESTS`, `MAX_LIVE_UPLOADS_PER_DAY`).

## Stack
Next.js 15 (App Router, TypeScript), Tailwind CSS 4, Neon PostgreSQL (`pg`), Gemini REST API, ExcelJS, Zod, Resend (HTTP API, Svix-signed inbound webhook), Vitest + PGlite (in-process Postgres for tests). Runtime dependencies: `next`, `react`, `react-dom`, `exceljs`, `zod`, `pg`.

## Input contract
One `.xlsx` workbook:

| Sheet | Columns |
|---|---|
| `Guests` | `guest_id`, `name`, `email`, `vip` (Yes/No, Y/N, True/False, 1/0) |
| `Event` (exactly one row) | `event_id`, `event_name`, `venue_capacity`, `host_email`, `reminder_gap_minutes`, `rsvp_window_minutes` (≤ 120) |

If an upload is invalid, the app lists every problem (by sheet, row and column), records the rejection, emails the host when the file has a valid host address (simulated in demo), and sends **nothing** to guests.

## How the 9 checks map to code

| # | Requirement | Where | Tests |
|---|---|---|---|
| 1 | Validate sheets, columns, values, unique IDs, emails, VIP, positive ints, window ≤ 120; block all guest email; notify host | `src/lib/xlsx/validate.ts`, `recordRejection` in `src/lib/engine/core.ts` | `tests/validation.test.ts`, `integration-extra` “invalid upload” |
| 2 | One invitation per guest at start, asks attendance / companions / dietary; subjects start `[event_id]`; only roster + host recipients | `startEvent`, `emails.ts`, `eligibility()` | `workflow` “check 2”, `units` subjects |
| 3 | Match by sender + token/thread; verified + de-duplicated webhook; Gemini structured JSON validated with Zod; untrusted content; never invent facts | `matchInbound`, `ingestReply`, `inbound/svix.ts`, `inbound/resend.ts`, `ai/gemini.ts`, `ai/schema.ts` | `workflow` “check 3”, `units` parser/Gemini/webhook, `integration-extra` webhook |
| 4 | At most one clarification; still unclear or unresolved at deadline → DECLINED with internal reason | `state.ts decideReply`, `runClose` | `workflow` “check 4”, `units` state machine |
| 5 | Reminders at `gap × k` for k = 1..2 to non-responders; stop on any reply; counters persisted | `startEvent` jobs, `runReminder` | `workflow` “check 5 + 8” |
| 6 | Declined / opted-out never emailed; eligibility rechecked right before every dispatch | `eligibility()` in `dispatchOutbox` | `workflow` “check 6” |
| 7 | Seats = 1 + plus_ones; VIP first, then confirmation time, then roster order; whole parties; never over capacity; waitlist notices; dietary only for seated | `allocation.ts`, `computeOutcomes`, `report.ts countDietary` | `workflow` “check 7”, `units` allocation |
| 8 | Close at first-invite time + window; deadline beats reminders; VIP no-reply → `[event_id] ESCALATION [guest_id]`; report frozen, late replies ignored | `runClose`, `ingestReply` late path | `workflow` “check 5 + 8”, `integration-extra` |
| 9 | Exactly one `[event_id] Final headcount` email, roster order, `id | STATUS | seats`, total and dietary counts; identical stored copy for download | `report.ts`, `reports` table (unique), `/api/events/[id]/report` | `units` report format, `workflow` |

## Architecture
See [ARCHITECTURE.md](ARCHITECTURE.md).

## Run locally
```bash
npm install
cp .env.example .env.local   # fill DATABASE_URL, GEMINI_API_KEY, CRON_SECRET (others optional)
npm run migrate              # optional; the app also applies the idempotent schema on first use
npm run dev
```

## Tests and checks
```bash
npm test          # Vitest: unit + integration (in-process Postgres via PGlite) + route-level tests
npm run typecheck
npm run lint
npm run build
```
The tests never call the network. A deterministic stub stands in for Gemini, and HTTP is mocked for Resend and Gemini failure modes. Fixtures are generated in code, with random IDs, sizes and timings.

## Deployment
1. Neon: create a free project and copy the **pooled** connection string into `DATABASE_URL`.
2. Vercel (Hobby): import the repo and set the env vars from `.env.example`.
3. Scheduler (free): a cron-job.org job calls `GET https://<app>/api/cron/tick` **every minute** with the header `Authorization: Bearer <CRON_SECRET>`. Each tick also polls the Gmail inbox for guest replies. Backups: a GitHub Actions workflow (`.github/workflows/scheduler.yml`; GitHub may delay or skip scheduled runs) and a daily Vercel cron (Vercel Hobby rejects anything more frequent).
4. Live email (free): set `GMAIL_USER` and `GMAIL_APP_PASSWORD` (a Google account with 2-Step Verification). Invitations, reminders, clarifications, confirmations, waitlist notices, escalations and the final report go to the real addresses in the sheet, and replies are read from that inbox (IMAP) each minute. Only unread mail tagged `[EVENT]` or containing `Ref:` is touched. Resend (`RESEND_API_KEY`) is the fallback; without a verified domain it only reaches the account owner.
5. Inbound (future): after you verify a receiving domain, set `INBOUND_REPLY_DOMAIN` and `RESEND_WEBHOOK_SECRET`, and point a Resend `email.received` webhook at `/api/webhooks/resend`.

## Assumptions (documented decisions)
- **Event start** is when the organiser presses *Start event*, after reviewing the roster. The RSVP deadline is that moment plus `rsvp_window_minutes`.
- **Reminders** go out at `start + k × gap` (k = 1, 2), and only if that moment is before the deadline. Any reply, even an unclear one, stops reminders.
- **No companions mentioned** means `plus_ones = 0`. Companions mentioned without a count (“my family”) is unclear, so the guest gets a clarification.
- **Unquantified dietary needs** (“vegetarian” with no number) count as 1. A party's dietary count is capped at its seats.
- **Allocation** fills seats greedily in priority order. A party that does not fit is waitlisted whole, and a later, smaller party may still take the remaining seats.
- **Changing a reply**: a confirmed guest may update their party. A larger party moves to the back of the queue (new confirmation time). Declined and opted-out are terminal.
- **Opt-out + clear acceptance** (“I'll come with my wife, but stop emailing me”) seats the guest and suppresses all further email to them.
- **Duplicate guest emails** are rejected, because replies could not be attributed reliably.
- **Live mode** is limited to `MAX_LIVE_GUESTS` (default 25) to stay inside free-tier sending limits.
- **Demo data** (events, guests, replies) is deleted automatically after 7 days.
- The final report's subject is `[event_id] Final headcount`, which meets both the case (“Final headcount”) and the rule that every subject starts with the event ID.
