import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RenderCanvas } from "@/components/studio/render-canvas";
import { MOCK_MARK } from "@/domain/mock-take";

const draw = (props: Partial<Parameters<typeof RenderCanvas>[0]>) =>
  renderToStaticMarkup(
    createElement(RenderCanvas, {
      seed: 5,
      status: "done",
      type: "image",
      direction: "Hero",
      outputUrl: "https://storage.test/cards/hero.png",
      testId: "card-c1",
      ...props,
    }),
  );

describe("an editor card's print", () => {
  it("says when its take came from a mock run", () => {
    expect(draw({ mock: true })).toContain(MOCK_MARK);
  });

  it("says nothing on a real take, nor while the next one is made", () => {
    expect(draw({})).not.toContain(MOCK_MARK);
    expect(draw({ mock: true, status: "rendering" })).not.toContain(MOCK_MARK);
  });
});
