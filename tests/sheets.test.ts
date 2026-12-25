import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { answerColumnSeparatorX, buildLayoutManifest, LEGACY_LAYOUT, type SheetLayout } from "@/config/sheet";
import { buildSheetsPdf } from "@/server/sheets-pdf";

function configuredLayout(id: string, values: Partial<SheetLayout> = {}): SheetLayout {
  const config = { ...LEGACY_LAYOUT, ...values, id };
  return { ...config, manifest: buildLayoutManifest(config, id) };
}

describe("configured answer sheet PDFs", () => {
  it.each([2, 3, 4] as const)("keeps column separators outside answer bubbles for %i columns", (columns) => {
    const layout = configuredLayout("separator-test", {
      columns,
      questionCount: 60,
      choiceCount: 6,
      choiceStyle: "latin",
    });
    const manifest = buildLayoutManifest(layout, layout.id);

    for (let column = 1; column < columns; column++) {
      const separatorX = answerColumnSeparatorX(manifest, column);
      expect(separatorX).not.toBeNull();
      if (separatorX === null) continue;

      const currentAnswers = manifest.answers.filter(
        (answer) => Math.floor(answer.question / manifest.rowsPerColumn) === column - 1,
      );
      const nextAnswers = manifest.answers.filter(
        (answer) => Math.floor(answer.question / manifest.rowsPerColumn) === column,
      );
      expect(separatorX).toBeLessThan(Math.min(...currentAnswers.map((answer) => answer.x - answer.radius)));
      expect(separatorX).toBeGreaterThan(Math.max(...nextAnswers.map((answer) => answer.x + answer.radius)));
    }
  });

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
