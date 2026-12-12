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

const OMNI_12: ModelValue = {
  provider: "google",
  model: "gemini-omni-1.2-flash",
  resolution: "720p",
};

describe("the video model picker", () => {
  it("offers Gemini Omni 1.2 Flash alone, priced at 720p, with 720p and 1080p", () => {
    const html = markup("video", OMNI_12);
    expect(options(html, "model-video")).toEqual([
      { text: "Gemini Omni 1.2 Flash · $0.07/s · 8 s $0.57", disabled: false },
    ]);
    expect(options(html, "model-video-resolution")).toEqual([
      { text: "720p", disabled: false },
      { text: "1080p", disabled: false },
    ]);
  });

  it("prices it at 1080p when 1080p is chosen", () => {
    const html = markup("video", { ...OMNI_12, resolution: "1080p" });
    expect(options(html, "model-video")).toEqual([
      { text: "Gemini Omni 1.2 Flash · $0.10/s · 8 s $0.84", disabled: false },
    ]);
  });

  it("shows a value still on Omni 1.1 as the disabled retired option, until another is picked", () => {
    const html = markup("video", {
      provider: "google",
      model: "gemini-omni-1.1-flash",
      resolution: "720p",
    });
    expect(options(html, "model-video")).toEqual([
      { text: "Gemini Omni 1.2 Flash · $0.07/s · 8 s $0.57", disabled: false },
      { text: "Gemini Omni 1.1 Flash (retired)", disabled: true },
    ]);
    // No resolution to pick for a model that is not offered.
    expect(options(html, "model-video-resolution")).toBeNull();
  });
});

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
