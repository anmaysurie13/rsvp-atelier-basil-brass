import { buildWorkbook, randomRoster } from "@/lib/xlsx/template";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A freshly randomised demo roster (new IDs, sizes, capacity and timing every time; example.org addresses only). */
export async function GET() {
  const r = randomRoster(Date.now());
  const buf = await buildWorkbook(r);
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="demo-roster-${String(r.event[0][0])}.xlsx"`,
      "cache-control": "no-store",
    },
  });
}
