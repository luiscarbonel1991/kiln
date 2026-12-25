import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { exportLabel, MockFrames } from "@/components/projects/mock-frames";

const frame = (key: string, label: string) => ({
  key,
  label,
  at: { destinationId: "etsy", slotKey: key },
});
const hero = frame("hero", "Hero");
const use = frame("in-use", "In use");
const draw = (mocks: (typeof hero)[]) =>
  renderToStaticMarkup(
    createElement(MockFrames, {
      testId: "export-etsy-mocks",
      mocks,
      item: (m: typeof hero) => createElement("b", null, m.label),
    }),
  ).replaceAll("<!-- -->", "");

describe("the mock takes a delivery would carry", () => {
  it("counts them, names each and says the way out", () => {
    const markup = draw([hero, use]);
    expect(markup).toContain('data-testid="export-etsy-mocks"');
    expect(markup).toContain("2 mock takes, not generated");
    expect(markup).toContain("<b>Hero</b>");
    expect(markup).toContain("<b>In use</b>");
    expect(markup).toContain(
      "generate one again, open it and undo its approval",
    );
    expect(draw([hero])).toContain("1 mock take, not generated");
  });

  it("draws nothing without one", () => {
    expect(draw([])).toBe("");
  });

  it("says on the button that they go along", () => {
    expect(exportLabel("Etsy", false, 0)).toBe("Export Etsy (.zip)");
    expect(exportLabel("Etsy", true, 0)).toBe("Export Etsy again (.zip)");
    expect(exportLabel("Etsy", false, 2)).toBe(
      "Export with 2 mock takes (.zip)",
    );
    expect(exportLabel("Etsy", true, 1)).toBe("Export with 1 mock take (.zip)");
  });
});
