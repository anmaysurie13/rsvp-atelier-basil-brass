import { NextResponse } from "next/server";
import { getDb, isDbConfigured } from "@/lib/db";
import { geminiConfigured, geminiModel } from "@/lib/ai/gemini";
import { inboundConfigured, liveChannel, liveConfigured, resendConfigured } from "@/lib/mail/adapter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Honest integration status: reports configuration and last verified scheduler run, never assumed success. */
export async function GET() {
  let db: "ok" | "not_configured" | "error" = isDbConfigured() ? "ok" : "not_configured";
  let lastTick: string | null = null;
  let dbError: string | null = null;
  if (db === "ok") {
    try {
      const d = await getDb();
      const r = await d.query(`SELECT created_at FROM audit_logs WHERE action='scheduler_tick' ORDER BY id DESC LIMIT 1`);
      lastTick = r.rows[0]?.created_at ? new Date(r.rows[0].created_at).toISOString() : null;
    } catch (e) {
      db = "error";
      dbError = (e as Error).message.slice(0, 200);
    }
  }
  const schedulerHealthy = lastTick ? Date.now() - new Date(lastTick).getTime() < 3 * 60_000 : false;
  return NextResponse.json(
    {
      database: db,
      databaseError: dbError,
      gemini: geminiConfigured() ? { configured: true, model: geminiModel() } : { configured: false },
      resend: { configured: resendConfigured(), from: process.env.RESEND_FROM || "RSVP Atelier <onboarding@resend.dev>" },
      live: { configured: liveConfigured(), channel: liveChannel(), sender: liveChannel() === "gmail" ? process.env.GMAIL_USER : null },
      inbound: { configured: inboundConfigured() },
      scheduler: { cronSecretSet: Boolean(process.env.CRON_SECRET), lastTick, healthy: schedulerHealthy },
    },
    { headers: { "cache-control": "no-store" } },
  );
}
