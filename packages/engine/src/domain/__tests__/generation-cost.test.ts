import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canAfford,
  costFromUsage,
  estimateGeneration,
  estimateScenes,
  estimateVideo,
  imagePrice,
  modelPriced,
  textEstimate,
  toMicros,
  videoCost,
  videoRate,
} from "@/domain/generation-cost";
import { OPENAI_2K } from "@/domain/image-size";
import { catalogFor, DEFAULT_IMAGE_QUALITY } from "@/domain/model-defaults";

const veo = (model: string, resolution?: "720p" | "1080p") => ({
  provider: "google",
  model,
  resolution,
});

describe("video cost", () => {
  it("prices Veo by the second at its resolution (ai.google.dev, 2026-10-06)", () => {
    expect(estimateVideo(veo("veo-3.1-fast-generate-preview"), 8)).toBe(0.8);
    expect(
      estimateVideo(veo("veo-3.1-fast-generate-preview", "1080p"), 8),
    ).toBe(0.96);
    expect(estimateVideo(veo("veo-3.1-lite-generate-preview"), 6)).toBe(0.3);
    expect(
      estimateVideo(veo("veo-3.1-lite-generate-preview", "1080p"), 8),
    ).toBe(0.64);
    expect(estimateVideo(veo("veo-3.1-generate-preview"), 8)).toBe(3.2);
    expect(estimateVideo(veo("veo-3.1-generate-preview", "1080p"), 8)).toBe(
      3.2,
    );
  });

  it("has no estimate for a length the model does not render there", () => {
    expect(estimateVideo(veo("veo-3.1-fast-generate-preview"), 12)).toBeNull();
    expect(
      estimateVideo(veo("veo-3.1-fast-generate-preview", "1080p"), 6),
    ).toBeNull();
    expect(estimateVideo(veo("veo-9"), 8)).toBeNull();
  });

  it("prices Omni 1.2 by the second at each resolution, plus a cent a clip", () => {
    const at720 = veo("gemini-omni-1.2-flash", "720p");
    const at1080 = veo("gemini-omni-1.2-flash", "1080p");
    // 5,792 video tokens a second at 720p, 8,688 at 1080p, $12 per 1M.
    expect(videoRate(at720)).toBe(0.0695);
    expect(videoRate(at1080)).toBe(0.1043);
    expect(estimateVideo(at720, 8)).toBe(0.566);
    expect(estimateVideo(at720, 15)).toBe(1.0525);
    expect(estimateVideo(at1080, 8)).toBe(0.8444);
    expect(estimateVideo(at1080, 15)).toBe(1.5745);
    // The default resolution is 720p.
    expect(estimateVideo(veo("gemini-omni-1.2-flash"), 8)).toBe(0.566);
    for (const model of [at720, at1080]) {
      expect(estimateVideo(model, 2)).toBeNull();
      expect(estimateVideo(model, 16)).toBeNull();
      expect(modelPriced(model, "video")).toBe(true);
    }
  });

  it("costs an Omni 1.2 clip from its usage at $12 per 1M video tokens", () => {
    // The 5 s clip measured on 1.1 (1,233 in, 28,960 video, 352 thinking),
    // at 1.2's prices: $1.50 in, $12 video and $9 text out per 1M.
    const usd = costFromUsage(veo("gemini-omni-1.2-flash"), {
      inputTextTokens: 133,
      inputImageTokens: 1100,
      outputTokens: 28960,
      outputTextTokens: 352,
    });
    expect(usd).toBeCloseTo(0.3525375, 9);
    expect(toMicros(usd ?? 0)).toBe(352_538);
  });

  it("an Omni 1.1 clip keeps the cost it was made at: its prices stay, only checkModel refuses it", () => {
    const omni = veo("gemini-omni-1.1-flash");
    expect(
      costFromUsage(omni, {
        inputTextTokens: 133,
        inputImageTokens: 1100,
        outputTokens: 28960,
        outputTextTokens: 352,
      }),
    ).toBeCloseTo(0.5118175, 9);
    expect(videoRate(omni)).toBe(0.1014);
    expect(modelPriced(omni, "video")).toBe(true);
  });

  it("prices Gemini Omni Flash by its tokens: 5,792 a second at $17.50 per 1M, plus a clip's input and thinking", () => {
    const omni = veo("gemini-omni-1.1-flash");
    expect(estimateVideo(omni, 5)).toBe(0.517);
    expect(estimateVideo(omni, 8)).toBe(0.8212);
    expect(estimateVideo(omni, 10)).toBe(1.024);
    expect(estimateVideo(omni, 11)).toBeNull();
    expect(estimateVideo(veo("gemini-omni-1.1-flash", "1080p"), 8)).toBeNull();
    // The clip measured on 2026-10-31: 1,233 in, 28,960 video, 352 thinking.
    const measured = costFromUsage(omni, {
      inputTextTokens: 133,
      inputImageTokens: 1100,
      outputTokens: 28960,
      outputTextTokens: 352,
    });
    expect(measured).toBeCloseTo(0.5118, 4);
    expect(measured ?? 1).toBeLessThan(estimateVideo(omni, 5) ?? 0);
  });

  it("keeps Sora's rates for old outputs only", () => {
    expect(videoCost({ provider: "openai", model: "sora-2" }, 12)).toBe(1.2);
  });

  it("prices every video model the catalog offers, at every length it renders", () => {
    for (const m of catalogFor("video")) {
      for (const [resolution, lengths] of Object.entries(m.seconds ?? {})) {
        for (const s of lengths ?? []) {
          expect(
            estimateVideo(
              {
                provider: m.provider,
                model: m.id,
                resolution: resolution as "720p" | "1080p",
              },
              s,
            ),
          ).not.toBeNull();
        }
      }
    }
  });
});

describe("text cost", () => {
  // Some text prices are dated: read them on a day before any change.
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-10-31T12:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("prices every text model the catalog offers", () => {
    for (const m of catalogFor("text")) {
      expect(
        textEstimate(
          { provider: m.provider, model: m.id },
          { inputTokens: 1000, outputTokens: 1000 },
        ),
      ).not.toBeNull();
    }
  });

  it("bounds a call by its input allowance and its output cap", () => {
    // gpt-6.1-sol: $2 in, $10 out per 1M.
    expect(
      textEstimate(
        { provider: "openai", model: "gpt-6.1-sol" },
        { inputTokens: 4000, outputTokens: 2000 },
      ),
    ).toBe(0.028);
    expect(
      textEstimate(
        { provider: "google", model: "gemini-3.8-flash" },
        { inputTokens: 4000, outputTokens: 2000 },
      ),
    ).toBe(0.0105);
    expect(
      textEstimate(
        { provider: "google", model: "gemini-3.1-flash-image" },
        { inputTokens: 1, outputTokens: 1 },
      ),
    ).toBeNull();
  });

  it("reads the price a provider dated from its day on", () => {
    const call = { inputTokens: 10_000, outputTokens: 10_000 };
    const argon = { provider: "google", model: "gemini-4-argon" };
    const flash = { provider: "google", model: "gemini-3.8-flash" };
    // $2 in, $10 out per 1M through November; $4 and $20 from December 1.
    expect(textEstimate(argon, call)).toBe(0.12);
    vi.setSystemTime(new Date("2026-11-30T23:59:00Z"));
    expect(textEstimate(argon, call)).toBe(0.12);
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    expect(textEstimate(argon, call)).toBe(0.24);
    expect(textEstimate(flash, call)).toBe(0.045);
    // The Flash models double on 2027-01-01, and so does what a call costs.
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
    expect(textEstimate(flash, call)).toBe(0.09);
    expect(
      costFromUsage(flash, {
        inputTextTokens: 10_000,
        inputImageTokens: 0,
        outputTokens: 10_000,
      }),
    ).toBe(0.09);
  });

  it("measures a text call from its usage, thinking billed as output", () => {
    expect(
      costFromUsage(
        { provider: "google", model: "gemini-3.8-flash" },
        { inputTextTokens: 600, inputImageTokens: 1100, outputTokens: 900 },
      ),
    ).toBeCloseTo((1700 * 0.75 + 900 * 3.75) / 1e6, 9);
  });
});

describe("generation cost", () => {
  it("prices every image model the catalog offers", () => {
    for (const m of catalogFor("image")) {
      expect(imagePrice({ provider: m.provider, model: m.id })).toBeDefined();
    }
  });

  it("sums one generation per scene at the pinned quality, by size, plus the edit's input allowance", () => {
    // gpt-image-2 medium: $0.053 square (the official table), $0.0453 at
    // 1024x1280 for 4:5 (1,510 tokens); input $0.01 typical, $0.02 at most.
    const e = estimateScenes([{ aspect: "1:1" }, { aspect: "4:5" }], {
      provider: "openai",
      model: "gpt-image-2",
    });
    expect(e).toEqual({
      count: 2,
      typical: 0.1183,
      max: 0.1383,
      quality: "medium",
      confidence: "official",
    });
  });

  it("reads the row of the quality the requests are sent with", () => {
    expect(DEFAULT_IMAGE_QUALITY).toBe("medium");
    expect(
      imagePrice({ provider: "openai", model: "gpt-image-2" }),
    ).toMatchObject({
      quality: DEFAULT_IMAGE_QUALITY,
      output: { square: 0.053, nonSquare: 0.041 },
    });
    expect(
      estimateGeneration(
        { provider: "openai", model: "gpt-image-1-mini" },
        "4:5",
      ),
    ).toEqual({ typical: 0.025, max: 0.035 });
  });

  it("Gemini charges per 1K image whatever the aspect", () => {
    const e = estimateScenes([{ aspect: "1:1" }, { aspect: "9:16" }], {
      provider: "google",
      model: "gemini-3.1-flash-image",
    });
    // $0.067 per image plus the reference and prompt read in ($0.0009
    // typical, $0.0025 at most) and its thinking ($0.003, $0.006 at most).
    expect(e?.typical).toBe(0.1418);
    expect(e?.max).toBe(0.151);
    expect(e?.quality).toBeNull();
  });

  it("returns null for a model without a pinned price", () => {
    expect(
      estimateScenes([{}], { provider: "openai", model: "gpt-image-9" }),
    ).toBeNull();
  });
});

describe("each aspect exactly at 1K", () => {
  it("prices GPT Image 2 at its own 1K size; the other GPT models at the standard one", () => {
    const at = (model: string, aspect: string) =>
      estimateGeneration({ provider: "openai", model }, aspect)?.typical;
    // 1,510 tokens at 1024x1280, 1,234 at 1008x1792, $30 per 1M.
    expect(at("gpt-image-2", "4:5")).toBe(0.0553);
    expect(at("gpt-image-2", "9:16")).toBe(0.047);
    expect(at("gpt-image-2", "2:3")).toBe(0.051);
    expect(at("gpt-image-1.5", "4:5")).toBe(0.06);
  });
});

describe("2K images", () => {
  const gpt2 = {
    provider: "openai",
    model: "gpt-image-2",
    size: "2k" as const,
  };

  it("prices GPT Image 2 at 2K from its output tokens at $30 per 1M (calculator, 2026-11-02)", () => {
    // 3,568 tokens square and 2,372 at 1600x2000 (medium), plus the edit's
    // input allowance as at 1K.
    expect(estimateGeneration(gpt2, "1:1")).toEqual({
      typical: 0.117,
      max: 0.127,
    });
    expect(estimateGeneration(gpt2, "4:5")).toEqual({
      typical: 0.0812,
      max: 0.0912,
    });
    expect(estimateGeneration({ ...gpt2, quality: "high" }, "1:1")).toEqual({
      typical: 0.4382,
      max: 0.4482,
    });
  });

  it("a model or aspect without 2K is priced at 1K, as it runs", () => {
    const mini = { provider: "openai", model: "gpt-image-1.5" };
    expect(estimateGeneration({ ...mini, size: "2k" }, "4:5")).toEqual(
      estimateGeneration(mini, "4:5"),
    );
    expect(estimateGeneration(gpt2, "21:9")).toEqual(
      estimateGeneration({ provider: "openai", model: "gpt-image-2" }, "21:9"),
    );
  });

  it("prices Gemini per 2K image: Nano Banana 2.1 $0.0504, 3 Pro as at 1K", () => {
    const nano = { provider: "google", model: "gemini-nano-banana-2.1" };
    const at1k = estimateGeneration(nano, "1:1");
    const at2k = estimateGeneration({ ...nano, size: "2k" }, "1:1");
    expect(
      Math.round(((at2k?.typical ?? 0) - (at1k?.typical ?? 0)) * 1e4) / 1e4,
    ).toBe(0.0168);
    const pro = { provider: "google", model: "gemini-3-pro-image" };
    expect(estimateGeneration({ ...pro, size: "2k" }, "4:5")).toEqual(
      estimateGeneration(pro, "4:5"),
    );
  });

  it("prices every model that offers 2K, at every 2K aspect and quality", () => {
    for (const m of catalogFor("image").filter((e) =>
      e.sizes?.includes("2k"),
    )) {
      for (const aspect of Object.keys(OPENAI_2K)) {
        for (const quality of m.qualities ?? [undefined]) {
          const model = { provider: m.provider, model: m.id, quality };
          const big = estimateGeneration({ ...model, size: "2k" }, aspect);
          expect(big, `${m.id} ${aspect} ${quality}`).not.toBeNull();
          expect(big?.max ?? 0).toBeGreaterThan(0);
        }
      }
    }
  });

  it("sums scenes each at its own size", () => {
    const e = estimateScenes(
      [
        { aspect: "1:1", size: "2k" },
        { aspect: "4:5", size: "1k" },
      ],
      { provider: "openai", model: "gpt-image-2" },
    );
    // $0.117 + $0.0553 typical.
    expect(e?.typical).toBe(0.1723);
  });
});

describe("actual cost and the monthly cap", () => {
  it("prices a finished generation from its token usage", () => {
    const usage = {
      inputTextTokens: 200,
      inputImageTokens: 1000,
      outputTokens: 4000,
    };
    expect(
      costFromUsage({ provider: "openai", model: "gpt-image-2" }, usage),
    ).toBeCloseTo(0.129, 6);
    expect(
      costFromUsage({ provider: "openai", model: "gpt-image-1-mini" }, usage),
    ).toBeCloseTo(0.0349, 6);
    expect(
      costFromUsage(
        { provider: "openai", model: "gemini-3.1-flash-image" },
        usage,
      ),
    ).toBeNull();
  });

  it("measures a Gemini image: the image at the image rate, text and thinking at the text rate", () => {
    // gemini-3.1-flash-image: $0.50 in, $60 image out, $3 text out per 1M; a
    // 1K image is 1,120 tokens ($0.0672).
    expect(
      costFromUsage(
        { provider: "google", model: "gemini-3.1-flash-image" },
        {
          inputTextTokens: 300,
          inputImageTokens: 1100,
          outputTokens: 1120,
          outputTextTokens: 200,
        },
      ),
    ).toBeCloseTo((1400 * 0.5 + 1120 * 60 + 200 * 3) / 1e6, 9);
  });

  it("prices Nano Banana 3 as Google lists it: 0.0498 typical and 0.0786 at most at 1K, 0.0666 and 0.0954 at 2K", () => {
    const nb3 = { provider: "google", model: "gemini-nano-banana-3" };
    // $0.0336 a 1K image, $0.0504 a 2K one, plus the edit's input ($1.50
    // per 1M) and what it thinks beside the image ($7.50 per 1M).
    expect(imagePrice(nb3)?.output).toEqual({
      square: 0.0336,
      nonSquare: 0.0336,
    });
    expect(estimateGeneration(nb3, "4:5")).toEqual({
      typical: 0.0498,
      max: 0.0786,
    });
    expect(estimateGeneration({ ...nb3, size: "2k" }, "4:5")).toEqual({
      typical: 0.0666,
      max: 0.0954,
    });
    // The dearest 2K scene measured (2026-12-28): 3,204 tokens of thinking.
    const dearest = costFromUsage(nb3, {
      inputTextTokens: 200,
      inputImageTokens: 0,
      outputTokens: 1680,
      outputTextTokens: 3204,
    });
    expect(dearest).toBeLessThan(0.0954);
    expect(dearest).toBeGreaterThan(0.0729);
    expect(
      costFromUsage(nb3, {
        inputTextTokens: 300,
        inputImageTokens: 1100,
        outputTokens: 1120,
        outputTextTokens: 200,
      }),
    ).toBeCloseTo((300 * 1.5 + 1100 * 1.5 + 1120 * 30 + 200 * 7.5) / 1e6, 9);
    expect(modelPriced(nb3, "image")).toBe(true);
  });

  it("prices Nano Banana 2.1 from Google's page (2026-10-31): $0.0336 a 1K image", () => {
    const nb21 = { provider: "google", model: "gemini-nano-banana-2.1" };
    expect(imagePrice(nb21)?.output).toEqual({
      square: 0.0336,
      nonSquare: 0.0336,
    });
    // $1.50 in, $30 image out, $7.50 text and thinking out per 1M.
    expect(
      costFromUsage(nb21, {
        inputTextTokens: 300,
        inputImageTokens: 1100,
        outputTokens: 1120,
        outputTextTokens: 200,
      }),
    ).toBeCloseTo((1400 * 1.5 + 1120 * 30 + 200 * 7.5) / 1e6, 9);
  });

  it("estimates a Gemini image at its 1K price plus its input and thinking allowances", () => {
    expect(
      estimateGeneration(
        { provider: "google", model: "gemini-3.1-flash-image" },
        "4:5",
      ),
    ).toEqual({ typical: 0.0709, max: 0.0755 });
    expect(
      estimateGeneration({ provider: "google", model: "gemini-3-pro-image" }),
    ).toEqual({ typical: 0.1496, max: 0.168 });
    // Nano Banana 2.1's edit on 2026-10-31 cost $0.0428 (986 tokens of
    // thinking): within its estimate.
    expect(
      estimateGeneration(
        { provider: "google", model: "gemini-nano-banana-2.1" },
        "4:5",
      ),
    ).toEqual({ typical: 0.0438, max: 0.0561 });
  });

  it("reads the row of the card's quality", () => {
    expect(
      estimateGeneration(
        { provider: "openai", model: "gpt-image-2", quality: "high" },
        "1:1",
      ),
    ).toEqual({ typical: 0.221, max: 0.231 });
  });

  it("estimates one generation per model and aspect", () => {
    expect(
      estimateGeneration({ provider: "openai", model: "gpt-image-2" }, "1:1"),
    ).toEqual({ typical: 0.063, max: 0.073 });
  });

  it("a further reference (a material sample) adds its input", () => {
    expect(
      estimateGeneration(
        { provider: "openai", model: "gpt-image-2" },
        "1:1",
        1,
      ),
    ).toEqual({ typical: 0.072, max: 0.085 });
    // Gemini's input max already allows three more; the typical grows.
    const gemini = { provider: "google", model: "gemini-3.1-flash-image" };
    expect(estimateGeneration(gemini, "4:5", 1)).toEqual({
      typical: 0.0715,
      max: 0.0755,
    });
  });

  it("canAfford counts spent + reserved + the request, exactly up to the cap", () => {
    const cap = toMicros(25);
    expect(
      canAfford({
        spentMicros: toMicros(20),
        reservedMicros: toMicros(4),
        requestMicros: toMicros(1),
        capMicros: cap,
      }),
    ).toBe(true);
    expect(
      canAfford({
        spentMicros: toMicros(20),
        reservedMicros: toMicros(4),
        requestMicros: toMicros(1) + 1,
        capMicros: cap,
      }),
    ).toBe(false);
  });
});

describe("the prices' sources", () => {
  // The comment block at the head of generation-cost.ts, its lines joined.
  const sources = () => {
    const text = readFileSync(
      new URL("../generation-cost.ts", import.meta.url),
      "utf8",
    );
    const head = text.slice(0, text.indexOf("export interface ImagePrice"));
    return head.replace(/\s*\n\s*\/\/\s*/g, " ");
  };

  it("names the day Google's page was read for Nano Banana 3 and Omni 1.2", () => {
    const head = sources();
    expect(head).toContain("2026-12-11");
    expect(head).toContain("Nano Banana 3");
    expect(head).toContain("Omni 1.2 Flash");
  });
});
