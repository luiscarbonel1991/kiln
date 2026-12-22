import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ModelChoice,
  type ModelValue,
  modelGroups,
} from "@/components/models/model-choice";
import type { ImageSize, ModelKind } from "@/domain/model-defaults";

const markup = (
  kind: ModelKind,
  value: ModelValue,
  frame?: { aspect?: string; size?: ImageSize },
) =>
  renderToStaticMarkup(
    createElement(ModelChoice, { kind, value, onChange: () => {}, frame }),
  );

// The picker's rows, flat: each one's name with its price, and whether it can
// be picked.
const rows = (
  kind: ModelKind,
  value: ModelValue,
  frame?: { aspect?: string; size?: ImageSize },
) =>
  modelGroups({ kind, value, frame }).flatMap((g) =>
    g.options.map((o) => ({
      text: [o.label, o.detail].filter(Boolean).join(" · "),
      disabled: o.disabled === true,
    })),
  );

const OMNI_12: ModelValue = {
  provider: "google",
  model: "gemini-omni-1.2-flash",
  resolution: "720p",
};

describe("the video model picker", () => {
  it("offers Gemini Omni 1.2 Flash alone, priced at 720p, with 720p and 1080p", () => {
    expect(rows("video", OMNI_12)).toEqual([
      { text: "Gemini Omni 1.2 Flash · $0.07/s · 8 s $0.57", disabled: false },
    ]);
    // The closed picker names the model and its price in the server's HTML.
    const html = markup("video", OMNI_12);
    expect(html).toContain("Gemini Omni 1.2 Flash");
    expect(html).toContain("$0.07/s · 8 s $0.57");
    expect(html).toContain('data-testid="model-video-resolution"');
  });

  it("prices it at 1080p when 1080p is chosen", () => {
    expect(rows("video", { ...OMNI_12, resolution: "1080p" })).toEqual([
      { text: "Gemini Omni 1.2 Flash · $0.10/s · 8 s $0.84", disabled: false },
    ]);
  });

  it("shows a value still on Omni 1.1 as the disabled retired option, until another is picked", () => {
    const old: ModelValue = {
      provider: "google",
      model: "gemini-omni-1.1-flash",
      resolution: "720p",
    };
    expect(rows("video", old)).toEqual([
      { text: "Gemini Omni 1.2 Flash · $0.07/s · 8 s $0.57", disabled: false },
      { text: "Gemini Omni 1.1 Flash (retired)", disabled: true },
    ]);
    // No resolution to pick for a model that is not offered.
    const html = markup("video", old);
    expect(html).toContain("Gemini Omni 1.1 Flash (retired)");
    expect(html).not.toContain("model-video-resolution");
  });
});

describe("the image model picker", () => {
  it("lists Nano Banana 3 under Google with its price, at 2K on a 2K frame", () => {
    const value: ModelValue = {
      provider: "google",
      model: "gemini-nano-banana-3",
    };
    expect(rows("image", value)).toContainEqual({
      text: "Gemini Nano Banana 3 · ≈ $0.044/image",
      disabled: false,
    });
    expect(rows("image", value, { aspect: "4:5", size: "2k" })).toContainEqual({
      text: "Gemini Nano Banana 3 · ≈ $0.061/image at 2K",
      disabled: false,
    });
  });

  it("leaves out a model shut down, and says when one on offer retires", () => {
    const [openai] = modelGroups({
      kind: "image",
      value: { provider: "openai", model: "gpt-image-2" },
      notes: [{ provider: "openai", keyPresent: false, lastError: null }],
    });
    expect(openai.label).toBe("OpenAI, no API key");
    expect(openai.options.map((o) => [o.label, o.hint])).toEqual([
      ["GPT Image 2", "Retires 2027-02-10"],
    ]);
  });
});
