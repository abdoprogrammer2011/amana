import { NextRequest } from "next/server";
import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { readFileSync } from "node:fs";
import path from "node:path";
import { withDatabaseContext, setDatabasePrincipal } from "@/server/db-context";
import { getDb } from "@/server/db";
import { loadReceipt } from "@/server/receipt";
import { verifyExamChain } from "@/server/domain";

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const receipt = await withDatabaseContext(async () => {
    setDatabasePrincipal({ receiptToken: token });
    return loadReceipt(await getDb(), token);
  });
  if (!receipt) return new Response("receipt_not_found", { status: 404 });

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`Objection report - ${receipt.serial}`);
  const fontPath = path.join(process.cwd(), "assets", "fonts", "Cairo_400Regular.ttf");
  const font = await doc.embedFont(readFileSync(fontPath), { subset: true });
  const boldPath = path.join(process.cwd(), "assets", "fonts", "Cairo_700Bold.ttf");
  const bold = await doc.embedFont(readFileSync(boldPath), { subset: true });
  const page = doc.addPage([595, 842]);
  let y = 800;
  const line = (text: string, size = 11, isBold = false) => {
    if (y < 42) return;
    page.drawText(text, { x: 42, y, size, font: isBold ? bold : font, color: rgb(0.08, 0.12, 0.18) });
    y -= size * 1.65;
  };

  line("Objection Evidence Report", 20, true);
  line(`Serial: ${receipt.serial}`, 13, true);
  line(`Exam: ${receipt.exam_name}`);
  line(`Committee: ${receipt.committee_name ?? "-"}`);
  line(`Student code: ${receipt.student_code ?? "-"}`);
  line(`Submitted: ${receipt.submitted_at ?? "-"}`);
  y -= 8;
  line("Fingerprints", 14, true);
  for (const fingerprint of receipt.fingerprints) {
    line(`${fingerprint.stage} #${fingerprint.attempt} | confidence ${Math.round(fingerprint.confidence * 100)}%`);
    line(`answers=${fingerprint.answers || "-"} code=${fingerprint.code_digits}`);
    line(`hash=${fingerprint.fingerprint_hash}`);
    line(`image_ref=${fingerprint.image_id ?? "none"}`);
  }
  y -= 8;
  line("Custody chain proof", 14, true);
  for (const stage of receipt.stages) {
    line(`${stage.stage} | ${stage.ts}`);
    line(stage.hash);
  }
  const chain = await withDatabaseContext(async () => {
    setDatabasePrincipal({ receiptToken: token });
    const db = await getDb();
    const exam = (await db.query<{ exam_id: string }>(
      "SELECT s.exam_id FROM receipts r JOIN sheets s ON s.id=r.sheet_id WHERE r.token=$1",
      [token],
    ))[0];
    return exam ? verifyExamChain(db, exam.exam_id) : { ok: false, reason: "unknown" as const };
  });
  y -= 8;
  line(`Chain verification: ${chain.ok ? "VALID" : "INVALID"}`, 13, true);

  const pdf = await doc.save();
  return new Response(pdf, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="objection-${receipt.serial}.pdf"`,
    },
  });
}
