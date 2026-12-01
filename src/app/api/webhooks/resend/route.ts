import { NextResponse } from "next/server";
import { handleResendWebhook } from "@/lib/inbound/resend";
import { handle } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Resend inbound webhook (Svix-signed). Duplicate deliveries are de-duplicated by email id. */
export async function POST(req: Request) {
  const raw = await req.text();
  return handle(async (db) => {
    const r = await handleResendWebhook(db, raw, {
      id: req.headers.get("svix-id"),
      timestamp: req.headers.get("svix-timestamp"),
      signature: req.headers.get("svix-signature"),
    });
    return NextResponse.json(r.body, { status: r.status });
  });
}
