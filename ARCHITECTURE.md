# Architecture

```
 XLSX upload ──► xlsx/validate.ts ──(invalid)──► recordRejection ─► outbox(host only)
                     │ valid
                     ▼
               createEvent (READY) ──Start──► startEvent: invites → outbox, jobs: reminder×≤2, close
                                                               │
   Resend webhook (Svix-verified) ─┐                           ▼
   Demo reply simulator ───────────┴► ingestReply ─► inbound_messages (unique per provider id)
                                         │ match sender + token/[event_id]
                                         ▼
                                  job parse_reply ─► ai/interpret (Gemini → Zod → normalise; rules fallback)
                                         ▼
                                  engine/state.decideReply (deterministic) ─► guests, clarification → outbox
   cron-job.org ─► /api/cron/tick ─► tick ─► processEvent: due jobs in time order (row-locked) ─► dispatchOutbox
                                                     close ─► allocation + report (unique) ─► escalations, waitlist, final
```

## Modules
| Module | Responsibility |
|---|---|
| `lib/xlsx/validate.ts` | Workbook parsing and contract validation. Collects every issue at once. |
| `lib/ai/gemini.ts`, `schema.ts`, `fallback.ts`, `interpret.ts` | The language-understanding layer only. Gemini runs with a JSON schema, temperature 0, a timeout and typed errors. Zod validates the output. Normalisation requires verbatim evidence, so it never invents counts. The rules fallback answers only unmistakable replies. |
| `lib/engine/state.ts` | Guest state machine: clarification cap, terminal states, opt-out. |
| `lib/engine/allocation.ts` | Capacity allocation: VIP first, then time, then roster order, keeping parties whole. |
| `lib/engine/report.ts` | Final report text and dietary counting. |
| `lib/engine/emails.ts` | Templates. Every subject starts with `[event_id]`. |
| `lib/engine/core.ts` | Persistence workflows: start, ingest, jobs, closure, outbox dispatch, eligibility recheck, virtual clock. |
| `lib/mail/adapter.ts` | Resend HTTP adapter with an idempotency key. It reports success only when Resend accepts the email. |
| `lib/inbound/*` | Svix signature verification and the Resend inbound handler. |

## Data (Neon)
`events`, `guests`, `inbound_messages`, `parsed_replies`, `jobs`, `outbox`, `reports`, `upload_rejections` and `audit_logs`. The schema is in `migrations/001_init.sql`. It is idempotent and applied automatically.

## Safety properties
- **Exactly-once effects.** Every email has a unique `idempotency_key` (`invite:<guest>`, `reminder:<guest>:<n>`, `clarify:<guest>`, `escalation:<guest>`, `waitlist:<guest>`, `final:<event>`). `reports.event_id` is unique, and so is `inbound_messages(channel, provider_message_id)`. CHECK constraints cap `reminders_sent ≤ 2` and `clarifications_sent ≤ 1`.
- **Concurrency.** Jobs and outbox rows are claimed with `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED)` and a lease (`locked_until`). Event rows are locked with `FOR UPDATE` during state changes. Expired leases are reclaimed after a crash.
- **Eligibility recheck.** Immediately before each send, the dispatcher re-reads the guest and the event. It suppresses mail to declined or opted-out guests, sends no reminders after a reply or after the deadline, and never mails a recipient outside the roster or the host.
- **Deadline precedence.** The close job has the highest priority, and runs are ordered by time. Reminders due at or after the deadline are never scheduled, and any that are still pending are cancelled at closure.
- **Untrusted email content.** Reply text is wrapped in delimiters, and the system prompt tells the model to ignore any instructions it contains. Quoted history is stripped. The output must match the schema and cite verbatim evidence.
- **No in-memory workflow state.** Everything lives in Postgres. The per-event virtual clock is a persisted offset (demo only).
- **Live limits.** Live mode is open (no login) so any organiser can upload and get real email, bounded by 150 guests per event and 30 live uploads per day. Each event has a private organiser link, and an anonymous session cookie keeps workspaces separate.
