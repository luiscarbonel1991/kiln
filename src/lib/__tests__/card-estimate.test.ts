import { describe, expect, it } from "vitest";
import { NO_TAKE_ROUTES, takeEstimate } from "@/domain/model-routing";
import { cardEstimate, estimateHint, sumEstimates } from "@/lib/card-estimate";

const image = {
  type: "image" as const,
  model: {
    provider: "openai" as const,
    model: "gpt-image-2",
    aspect: "1:1",
    guidance: 7.5,
    strength: 0.65,
    quality: "medium" as const,
  },
  references: [],
};

describe("a studio card's price", () => {
  it("prices an image on its model and a video by its length", () => {
    expect(cardEstimate(image)).not.toBeNull();
    const video = cardEstimate({
      type: "video",
      model: {
        ...image.model,
        provider: "google",
        model: "veo-3.1-fast-generate-preview",
      },
      references: [],
      video: { durationSec: 8, motion: "light", startFrameAssetId: null },
    });
    expect(video).toEqual({ typical: 0.8, max: 0.8 });
    expect(estimateHint({ typical: 0.8, max: 0.8 })).toBe("$0.80");
    expect(estimateHint({ typical: 0.05, max: 0.06 })).toBe("≈ $0.05–0.06");
  });

  it("prices a studio video on Omni 1.2 at its length and resolution", () => {
    const omni = (resolution: "720p" | "1080p", durationSec: number) =>
      cardEstimate({
        type: "video",
        model: {
          ...image.model,
          provider: "google",
          model: "gemini-omni-1.2-flash",
          resolution,
        },
        references: [],
        video: { durationSec, motion: "light", startFrameAssetId: null },
      });
    expect(omni("720p", 8)).toEqual({ typical: 0.566, max: 0.566 });
    expect(omni("720p", 15)).toEqual({ typical: 1.0525, max: 1.0525 });
    expect(omni("1080p", 12)).toEqual({ typical: 1.2616, max: 1.2616 });
    expect(estimateHint({ typical: 1.5745, max: 1.5745 })).toBe("$1.57");
  });

  it("adds several, and says nothing is known when one has no price", () => {
    expect(
      sumEstimates([
        { typical: 0.05, max: 0.06 },
        { typical: 0.1, max: 0.12 },
      ]),
    ).toEqual({ typical: 0.15, max: 0.18 });
    expect(sumEstimates([{ typical: 0.05, max: 0.06 }, null])).toBeNull();
    expect(
      cardEstimate({ ...image, model: { ...image.model, model: "unpriced" } }),
    ).toBeNull();
  });
});

describe("a planned frame's price in the card editor", () => {
  // What the queue reserves for a planned frame: its destination's size (2K
  // for Etsy) and the look at the scene when the maker has it on.
  const look = { typical: 0.002, max: 0.004 };
  const nanoBanana = {
    ...image.model,
    provider: "google" as const,
    model: "gemini-nano-banana-3",
  };
  const frame = (model: typeof image.model | typeof nanoBanana) => ({
    ...image,
    id: "etsy.hero",
    model,
  });

  it("prices an Etsy frame at 2K, as the queue does, on Google and OpenAI", () => {
    for (const model of [nanoBanana, image.model]) {
      const planned = cardEstimate(frame(model), NO_TAKE_ROUTES, {
        planned: true,
      });
      const queued = takeEstimate({ ...model, size: "2k" }, 0, null);
      expect(planned).toEqual(queued);
      const studio = cardEstimate(frame(model));
      expect(planned?.max).toBeGreaterThan(studio?.max ?? Infinity);
    }
  });

  it("adds the look at the scene when the maker has it on", () => {
    const planned = cardEstimate(
      frame(nanoBanana),
      { ...NO_TAKE_ROUTES, look },
      { planned: true },
    );
    expect(planned).toEqual(
      takeEstimate({ ...nanoBanana, size: "2k" }, 0, null, look),
    );
  });

  it("leaves a studio card at 1K with no look", () => {
    expect(
      cardEstimate(frame(nanoBanana), { ...NO_TAKE_ROUTES, look }),
    ).toEqual(takeEstimate(nanoBanana, 0, null));
  });
});
