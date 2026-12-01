import { blankTemplate } from "@/lib/xlsx/template";

export const runtime = "nodejs";

export async function GET() {
  const buf = await blankTemplate();
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": 'attachment; filename="BasilBrass_Input_Template.xlsx"',
    },
  });
}
