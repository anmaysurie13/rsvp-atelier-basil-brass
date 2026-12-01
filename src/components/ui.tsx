"use client";
import React from "react";

export function StatusBadge({ s }: { s: string }) {
  const map: Record<string, string> = {
    ATTENDING: "bg-sage-50 text-sage",
    WAITLISTED: "bg-amber-50 text-amber",
    DECLINED: "bg-wine-50 text-burgundy",
    NO_REPLY: "bg-parchment text-muted",
    NOT_INVITED: "bg-parchment text-muted",
    AWAITING_CLARIFICATION: "bg-amber-50 text-amber",
    INTERPRETING: "bg-champagne-soft text-burgundy-deep",
    READY: "bg-parchment text-muted",
    RUNNING: "bg-sage-50 text-sage",
    CLOSED: "bg-wine-50 text-burgundy",
  };
  const label = s === "AWAITING_CLARIFICATION" ? "CLARIFYING" : s === "NOT_INVITED" ? "NOT INVITED" : s.replace("_", " ");
  return <span className={`badge ${map[s] ?? "bg-parchment text-muted"}`}>{label}</span>;
}

export function ChannelBadge({ channel, status }: { channel: string; status: string }) {
  if (status === "suppressed") return <span className="badge bg-parchment text-muted">Suppressed</span>;
  if (status === "failed") return <span className="badge bg-wine-50 text-burgundy">Failed</span>;
  if (status === "queued" || status === "sending") return <span className="badge bg-champagne-soft text-burgundy-deep">Queued</span>;
  if (channel === "simulated") return <span className="badge border border-dashed border-champagne text-burgundy-deep">Simulated · not delivered</span>;
  return <span className="badge bg-sage-50 text-sage">Delivered via {channel === "gmail" ? "Gmail" : "Resend"}</span>;
}

export function Stat({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "gold" | "wine" }) {
  return (
    <div className={`card p-4 ${tone === "wine" ? "border-burgundy/30" : ""}`}>
      <div className="eyebrow">{label}</div>
      <div className={`font-display mt-1 text-4xl font-semibold ${tone === "wine" ? "text-burgundy" : "text-ink"}`}>{value}</div>
      {hint ? <div className="mt-1 text-xs text-muted">{hint}</div> : null}
    </div>
  );
}

export function fmtTime(d: string | Date | null | undefined) {
  if (!d) return "—";
  const x = new Date(d);
  return x.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function Alert({ tone = "info", children, title }: { tone?: "info" | "error" | "warn" | "ok"; children: React.ReactNode; title?: string }) {
  const cls = {
    info: "border-champagne bg-champagne-soft/50",
    error: "border-burgundy/40 bg-wine-50",
    warn: "border-amber/40 bg-amber-50",
    ok: "border-sage/40 bg-sage-50",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`rounded-xl border px-4 py-3 text-sm ${cls}`}>
      {title ? <div className="mb-1 font-semibold">{title}</div> : null}
      {children}
    </div>
  );
}
