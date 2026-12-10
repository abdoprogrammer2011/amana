import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { buildLayoutManifest, LEGACY_LAYOUT, type SheetLayout } from "@/config/sheet";
import { buildSheetsPdf } from "@/server/sheets-pdf";

function configuredLayout(id: string, values: Partial<SheetLayout> = {}): SheetLayout {
  const config = { ...LEGACY_LAYOUT, ...values, id };
  return { ...config, manifest: buildLayoutManifest(config, id) };
}

describe("configured answer sheet PDFs", () => {
  it("adds the configured essay pages after each serialised bubble sheet", async () => {
    const pdf = await buildSheetsPdf([
      {
        serial: "100001",
        payload: "signed-layout-payload",
        essayPayloads: ["signed-page-1", "signed-page-2"],
        layout: configuredLayout("layout-1", { subject: "اللغة العربية", questionCount: 18, essayCount: 2, essayLines: 6 }),
      },
      {
        serial: "100002",
        payload: "signed-layout-payload",
        layout: configuredLayout("layout-2", { subject: "اللغة الإنجليزية", questionCount: 40, choiceStyle: "latin", essayCount: 0 }),
      },
    ], "امتحان");
    const document = await PDFDocument.load(pdf);
    expect(document.getPageCount()).toBe(4);
  });
});
