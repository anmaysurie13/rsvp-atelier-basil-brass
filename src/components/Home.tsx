"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, ChannelBadge, StatusBadge, fmtTime } from "./ui";
import { Candles, Laurel, WaxSeal } from "./Ornaments";

interface Status {
  database: string;
  databaseError: string | null;
  gemini: { configured: boolean; model?: string };
  resend: { configured: boolean; from: string };
  live: { configured: boolean; channel: string | null; sender: string | null };
  inbound: { configured: boolean };
  scheduler: { cronSecretSet: boolean; lastTick: string | null; healthy: boolean };
}
interface Issue {
  sheet?: string;
  row?: number;
  column?: string;
  message: string;
}
interface EvRow {
  id: string;
  mode: string;
  event_code: string;
  event_name: string;
  status: string;
  created_at: string;
  guests: number;
}
interface Notice {
  id: string;
  channel: string;
  to_email: string;
  subject: string;
  body_text: string;
  status: string;
  error: string | null;
  created_at: string;
}


const EVENINGS = [
  { key: "monsoon", title: "Monsoon Client Dinner", tag: "Client dinner", glyph: "Dîner", guests: 40, capacity: 34, window: 60, art: "bg-[linear-gradient(135deg,#4f1220,#7a2a3a_55%,#2b0a12)]", blurb: "Forty guests, thirty-four seats. Watch VIPs seat first and the late repliers land on the waitlist." },
  { key: "offsite", title: "Founders' Offsite, Lonavala", tag: "Offsite", glyph: "Retreat", guests: 24, capacity: 30, window: 45, art: "bg-[linear-gradient(135deg,#34452f,#5d7553_55%,#1f2b1c)]", blurb: "A relaxed weekend roster with room to spare — ideal for testing plus-ones and dietary notes." },
  { key: "gala", title: "Heritage Gala on the Lawns", tag: "Gala", glyph: "Gala", guests: 60, capacity: 70, window: 90, art: "bg-[linear-gradient(135deg,#7a5a24,#c4a46a_55%,#5c4116)]", blurb: "Sixty guests across a ninety-minute window, with two rounds of gentle reminders." },
  { key: "launch", title: "Product Launch Soirée", tag: "Launch", glyph: "Soirée", guests: 18, capacity: 14, window: 45, art: "bg-[linear-gradient(135deg,#2b2025,#4b3a40_55%,#120c0e)]", blurb: "An intimate room that overflows fast — the clearest way to see party-aware allocation." },
] as const;

export default function Home() {
  const router = useRouter();
  const [status, setStatus] = useState<Status | null>(null);
  const [events, setEvents] = useState<EvRow[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [mode, setMode] = useState<"demo" | "live">("demo");
  const [liveKey, setLiveKey] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [hostNote, setHostNote] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    fetch("/api/status").then((r) => r.json()).then(setStatus).catch(() => null);
    const r = await fetch("/api/events").catch(() => null);
    if (r?.ok) setEvents((await r.json()).events);
    const n = await fetch("/api/rejections").catch(() => null);
    if (n?.ok) setNotices((await n.json()).notices);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function upload(f: File | null = file) {
    if (!f) {
      setError("Choose or drop an .xlsx file first.");
      return;
    }
    setBusy(true);
    setError(null);
    setIssues([]);
    setHostNote(null);
    const fd = new FormData();
    fd.append("file", f);
    fd.append("mode", mode);
    if (mode === "live") fd.append("liveKey", liveKey);
    try {
      const r = await fetch("/api/events", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({ error: `Upload failed (HTTP ${r.status}).` }));
      if (r.ok) {
        router.push(`/e/${j.id}`);
        return;
      }
      setError(j.error ?? "Upload failed.");
      setIssues(j.errors ?? []);
      if (r.status === 422 && j.errors) {
        setHostNote(
          j.hostNotified
            ? j.channel === "simulated"
              ? "The host has been notified by a simulated email (shown below). Demo mode never sends real email."
              : "The host has been emailed the list of problems."
            : j.hostNotice === "no_valid_host_email"
              ? "No valid host email was found in the file, so the host could not be notified."
              : `The host notification could not be delivered: ${j.hostNoticeError ?? j.hostNotice}.`,
        );
      }
      load();
    } catch {
      setError("Network error — the upload did not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function openSample(theme?: string) {
    setPending(theme ?? "random");
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(theme ? `/api/sample?theme=${theme}` : "/api/sample");
      const blob = await r.blob();
      const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "demo-roster.xlsx";
      const f = new File([blob], name, { type: blob.type });
      setFile(f);
      await upload(f);
    } finally {
      setBusy(false);
    }
  }

  const liveReady = status?.live.configured;

  return (
    <div className="space-y-10">
      <section className="wine-panel rise relative grid gap-8 overflow-hidden rounded-[2rem] p-6 sm:p-10 lg:grid-cols-[1.05fr_1fr] lg:items-center">
        <Laurel className="pointer-events-none absolute -left-4 bottom-0 h-56 text-champagne/25" />
        <Laurel className="pointer-events-none absolute right-[42%] -top-6 hidden h-40 text-champagne/15 lg:block" flip />
        <div className="relative">
          <div className="flex items-center gap-4">
            <WaxSeal className="h-16 w-16 drop-shadow-lg" />
            <p className="eyebrow !text-champagne-soft">The headcount concierge · Pune</p>
          </div>
          <h1 className="font-display mt-5 text-5xl leading-[1.02] font-semibold sm:text-6xl">
            Every seat, <em className="foil font-semibold">accounted for.</em>
            <br />
            <span className="text-[#f7ecd9]/90">Without chasing a single guest.</span>
          </h1>
          <p className="mt-5 max-w-xl text-[#f7ecd9]/80">
            Drop in the guest list. RSVP Atelier writes to every guest once, reads their replies in their own words, sends gentle reminders and one clarification, seats VIPs
            first — then hands the host one final headcount and a dietary summary when the window closes.
          </p>
          <div className="mt-6 flex flex-wrap gap-2 text-xs">
            {["No login", "Caterer never contacted", "VIPs seated first", "Report within 2 hours"].map((t) => (
              <span key={t} className="badge border border-champagne/50 bg-white/5 text-champagne-soft">
                {t}
              </span>
            ))}
          </div>
          <Candles className="mt-6 hidden h-28 sm:block" />
        </div>

        <div className="invite-card rise rise-2 relative p-5 text-ink sm:p-7">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="eyebrow">For the host or organiser</p>
              <h2 className="font-display text-3xl font-semibold text-burgundy">Begin an event</h2>
            </div>
            <div role="radiogroup" aria-label="Mode" className="flex rounded-full border border-linen bg-parchment p-1 text-sm">
              {(["demo", "live"] as const).map((m) => (
                <button
                  key={m}
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => setMode(m)}
                  className={`rounded-full px-3 py-1 font-semibold ${mode === m ? "bg-burgundy text-ivory" : "text-muted"}`}
                >
                  {m === "demo" ? "Demo" : "Live"}
                </button>
              ))}
            </div>
          </div>
          <p className="mt-1 text-sm text-muted">
            {mode === "demo"
              ? "Demo: simulated inbox and outbox, type any guest reply, fast-forward time. Never sends real email."
              : "Live: real email to every guest address in the sheet, real replies read from the inbox every minute. Requires the organiser's private live-access key."}
          </p>

          {mode === "live" && !liveReady ? (
            <div className="mt-3">
              <Alert tone="warn" title="Live mode is not configured on this deployment">
                Real sending needs a Gmail app password (or Resend key) and <span className="mono">LIVE_ACCESS_KEY</span>. Demo mode remains fully functional.
              </Alert>
            </div>
          ) : null}

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              const f = e.dataTransfer.files?.[0];
              if (f) setFile(f);
            }}
            className={`mt-4 rounded-2xl border-2 border-dashed p-6 text-center transition ${drag ? "border-burgundy bg-wine-50" : "border-champagne/70 bg-ivory"}`}
          >
            <p className="font-display text-xl">{file ? file.name : "Drop the guest list here"}</p>
            <p className="mt-1 text-xs text-muted">Excel .xlsx with sheets “Guests” and “Event” · max 5 MB</p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <button className="btn btn-ghost" onClick={() => inputRef.current?.click()}>
                Choose file
              </button>
              <a className="btn btn-ghost" href="/api/template">
                Download template
              </a>
            </div>
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="sr-only"
              aria-label="Guest list file"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>

          {mode === "live" && liveReady ? (
            <label className="mt-3 block text-sm">
              <span className="eyebrow">Organiser live-access key</span>
              <input className="field mt-1" type="password" autoComplete="off" value={liveKey} onChange={(e) => setLiveKey(e.target.value)} />
            </label>
          ) : null}

          <div className="mt-4 flex flex-wrap gap-2">
            <button className="btn btn-primary" disabled={busy || !file || (mode === "live" && (!liveReady || !liveKey))} onClick={() => upload()}>
              {busy ? "Checking…" : "Validate & review roster"}
            </button>
            {mode === "demo" ? (
              <button className="btn btn-gold" disabled={busy} onClick={() => openSample()} title="Generates a new random roster each time">
                Try a random demo roster
              </button>
            ) : null}
          </div>

          <div aria-live="polite" className="mt-4 space-y-3">
            {error ? (
              <Alert tone="error" title={error}>
                {issues.length ? (
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {issues.map((i, k) => (
                      <li key={k}>
                        {i.sheet ? <b>{i.sheet}</b> : null}
                        {i.row ? ` · row ${i.row}` : ""}
                        {i.column ? ` · ${i.column}` : ""}
                        {i.sheet || i.row || i.column ? ": " : ""}
                        {i.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </Alert>
            ) : null}
            {hostNote ? <Alert tone="info">{hostNote}</Alert> : null}
          </div>
        </div>
      </section>

      <section aria-labelledby="how" className="rise rise-3 space-y-5">
        <div className="flourish">
          <h2 id="how" className="font-display text-3xl font-semibold text-burgundy">
            How the evening comes together
          </h2>
        </div>
        <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["I", "The host uploads", "The host or organiser drops the Basil & Brass Excel (Guests + Event sheets). Every problem is listed at once; nothing is sent until the roster is clean."],
            ["II", "Guests are invited", "Each guest gets one invitation asking if they're coming, who they're bringing and any dietary needs. Subjects start with the event ID."],
            ["III", "Replies are read", "Guests answer in their own words. Gemini reads each reply; fixed rules decide seats, a single clarification, reminders and confirmations."],
            ["IV", "The host gets the count", "At the deadline the window seals: VIPs first, then reply order, never over capacity. One final headcount and dietary summary goes to the host."],
          ].map(([n, t, d]) => (
            <li key={n} className="invite-card p-5">
              <div className="step-num">{n}</div>
              <h3 className="font-display mt-2 text-xl font-semibold">{t}</h3>
              <p className="mt-1 text-sm text-muted">{d}</p>
            </li>
          ))}
        </ol>
      </section>

      {status?.database && status.database !== "ok" ? (
        <Alert tone="error">The database is not reachable, so events cannot be stored right now. {status.databaseError}</Alert>
      ) : null}

      <section aria-labelledby="evenings" className="space-y-5">
        <div className="flourish">
          <h2 id="evenings" className="font-display text-3xl font-semibold text-burgundy">
            Evenings to try
          </h2>
        </div>
        <p className="mx-auto max-w-2xl text-center text-sm text-muted">
          Each card opens a fresh demo event with its own generated guest list. Reply as any guest, fast-forward the clock and watch the headcount seal itself.
        </p>
        <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {EVENINGS.map((e) => (
            <li key={e.key} className="invite-card group flex flex-col overflow-hidden p-0">
              <div className={`relative h-36 overflow-hidden rounded-t-[1.2rem] ${e.art}`}>
                <Laurel className="absolute -left-2 bottom-0 h-28 text-champagne-soft/40" />
                <Laurel className="absolute -right-2 bottom-0 h-28 text-champagne-soft/40" flip />
                <span className="font-display absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-5xl italic text-champagne-soft/90">{e.glyph}</span>
                <span className="badge absolute right-3 top-3 border border-champagne-soft/50 bg-black/15 text-champagne-soft">{e.tag}</span>
              </div>
              <div className="flex flex-1 flex-col p-5">
                <h3 className="font-display text-2xl font-semibold leading-tight">{e.title}</h3>
                <p className="mt-1 flex-1 text-sm text-muted">{e.blurb}</p>
                <div className="mt-3 flex flex-wrap gap-1 text-[0.7rem]">
                  <span className="badge bg-parchment text-ink">{e.guests} guests</span>
                  <span className="badge bg-parchment text-ink">{e.capacity} seats</span>
                  <span className="badge bg-parchment text-ink">{e.window} min window</span>
                </div>
                <button className="btn btn-primary mt-4 w-full" disabled={busy} onClick={() => openSample(e.key)}>
                  {busy && pending === e.key ? "Setting the table…" : "Open this evening"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {events.length ? (
      <section id="events" aria-labelledby="my-events" className="space-y-3">
        <h2 id="my-events" className="font-display text-3xl font-semibold text-burgundy">
          My events
        </h2>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {events.map((e) => (
              <li key={e.id}>
                <Link href={`/e/${e.id}`} className="card block p-4 hover:border-champagne">
                  <div className="flex items-center justify-between gap-2">
                    <span className="mono text-xs text-muted">[{e.event_code}]</span>
                    <span className="flex gap-1">
                      <span className={`badge ${e.mode === "live" ? "bg-burgundy text-ivory" : "border border-dashed border-champagne text-burgundy-deep"}`}>{e.mode}</span>
                      <StatusBadge s={e.status} />
                    </span>
                  </div>
                  <div className="font-display mt-2 text-xl font-semibold">{e.event_name}</div>
                  <div className="text-xs text-muted">
                    {e.guests} guests · created {fmtTime(e.created_at)}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
      </section>
      ) : null}

      {notices.length ? (
        <section aria-labelledby="notices" className="space-y-3">
          <h2 id="notices" className="font-display text-2xl font-semibold">
            Host notices for rejected uploads
          </h2>
          <ul className="space-y-3">
            {notices.map((n) => (
              <li key={n.id} className="card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{n.subject}</span>
                  <ChannelBadge channel={n.channel} status={n.status} />
                </div>
                <div className="text-xs text-muted">
                  To {n.to_email} · {fmtTime(n.created_at)}
                  {n.error ? ` · ${n.error}` : ""}
                </div>
                <pre className="mono mt-2 whitespace-pre-wrap text-xs">{n.body_text}</pre>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
