import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ModelChoice, type ModelValue } from "@/components/models/model-choice";
import type { ImageSize, ModelKind } from "@/domain/model-defaults";

const markup = (
  kind: ModelKind,
  value: ModelValue,
  frame?: { aspect?: string; size?: ImageSize },
) =>
  renderToStaticMarkup(
    createElement(ModelChoice, { kind, value, onChange: () => {}, frame }),
  );

// The options of the select whose test id is given: each one's text, and
// whether it is disabled.
function options(html: string, testId: string) {
  const select = new RegExp(
    `<select[^>]*data-testid="${testId}"[^>]*>(.*?)</select>`,
  ).exec(html)?.[1];
  if (select === undefined) return null;
  return [...select.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map(
    ([, attrs, text]) => ({ text, disabled: /\sdisabled=""/.test(attrs) }),
  );
}

describe("the image model picker", () => {
  it("lists Nano Banana 3 under Google with its price, at 2K on a 2K frame", () => {
    const value: ModelValue = {
      provider: "google",
      model: "gemini-nano-banana-3",
    };
    expect(options(markup("image", value), "model-image")).toContainEqual({
      text: "Gemini Nano Banana 3 · ≈ $0.044/image",
      disabled: false,
    });
    expect(
      options(
        markup("image", value, { aspect: "4:5", size: "2k" }),
        "model-image",
      ),
    ).toContainEqual({
      text: "Gemini Nano Banana 3 · ≈ $0.061/image at 2K",
      disabled: false,
    });
  });
});
