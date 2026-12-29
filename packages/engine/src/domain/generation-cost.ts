import {
  DEFAULT_EFFORT,
  type Effort,
  effortOn,
  effortScale,
} from "@/domain/effort";
import { openaiSize, sizeOn } from "@/domain/image-size";
import {
  DEFAULT_IMAGE_QUALITY,
  DEFAULT_VIDEO_RESOLUTION,
  type ImageQuality,
  type ImageSize,
  modelEntry,
  modelLabel,
  PROVIDER_LABELS,
  ProviderId,
  type VideoResolution,
} from "@/domain/model-defaults";

// What a generation costs before anything is generated (cost before spend).
// Prices are pinned with their date and source; a model without one cannot be
// queued or run under the cap.
//
// Sources:
// - Google, checked 2026-10-06: https://ai.google.dev/gemini-api/docs/pricing
//   (official). Images: one price per 1K image whatever the aspect (1,120
//   output tokens); text and thinking beside the image at the text rate. Veo:
//   per second by resolution, audio included. Text: per 1M tokens, thinking
//   billed as output; text checked again 2026-10-31, with the prices Google
//   has dated (Gemini 4 Argon from 2026-12-01, the Flash models from
//   2027-01-01). Checked again 2026-10-31 for Gemini Omni Flash (video tokens)
//   and Gemini Nano Banana 2.1, and again 2026-12-11 for Gemini Nano Banana 3
//   and Gemini Omni 1.2 Flash.
// - OpenAI, checked 2026-10-04 (images) and 2026-10-31 (text): the output cost
//   per image by quality and size from the image generation guide's cost table
//   (https://developers.openai.com/api/docs/guides/image-generation,
//   "Calculating costs"), and https://developers.openai.com/api/docs/pricing
//   for token prices. Kiln pins the request quality, so the estimate reads that
//   row. Measured 2026-10-04 on gpt-image-2 medium (6 live edits): exactly 1756
//   output tokens square and 1372 portrait every time ($0.0527 / $0.0412, the
//   table's figures), so the output needs no margin once the quality is pinned
//   ("auto" varied per image). An edit also pays its input (the reference
//   image, at high fidelity on gpt-image-2, and the prompt): measured at
//   203-206 text + 1024 image tokens (~$0.0092) with a 1024px reference; the
//   input max leaves room for longer prompts and larger references.
// - GPT Image 2's own sizes (each aspect exactly, at 1K and 2K), checked
//   2026-11-02: output tokens from the guide's output-token calculator (it
//   gives 1756 / 1372 at 1024 medium, as measured), billed at its image
//   output rate; Gemini's per 2K image from its pricing page.

export interface ImagePrice {
  provider: "google" | "openai";
  model: string;
  // The quality the request is sent with; null where the API has none.
  quality: ImageQuality | null;
  // $ per image: square (1024x1024) and non-square (1024x1536 / 1536x1024).
  output: { square: number; nonSquare: number };
  input: { typical: number; max: number };
  // The text and thinking written beside the image (Gemini; none on OpenAI).
  beside: { typical: number; max: number };
  confidence: "official" | "derived";
}

export const PRICES_AS_OF = "2026-10-06";

// $ per 1M tokens. An image model's main output is the image (`imageOut`),
// a video model's the video (`videoOut`); text and thinking beside it bill at
// `textOut`. A text model's output, thinking included, bills at `textOut`.
interface Prices {
  textIn: number;
  imageIn: number;
  textOut: number;
  imageOut: number;
  videoOut?: number;
}
// A price the provider has dated: `later` applies from its day (UTC) on.
interface TokenPrices extends Prices {
  later?: Prices & { from: string };
}

const TOKEN_PRICES: Record<string, TokenPrices> = {
  "openai/gpt-image-2": { textIn: 5, imageIn: 8, textOut: 0, imageOut: 30 },
  "openai/gpt-image-1.5": { textIn: 5, imageIn: 8, textOut: 0, imageOut: 32 },
  "openai/gpt-image-1-mini": {
    textIn: 2,
    imageIn: 2.5,
    textOut: 0,
    imageOut: 8,
  },
  "google/gemini-nano-banana-2.1": {
    textIn: 1.5,
    imageIn: 1.5,
    textOut: 7.5,
    imageOut: 30,
  },
  "google/gemini-nano-banana-3": {
    textIn: 1.5,
    imageIn: 1.5,
    textOut: 7.5,
    imageOut: 30,
  },
  "google/gemini-3.1-flash-image": {
    textIn: 0.5,
    imageIn: 0.5,
    textOut: 3,
    imageOut: 60,
  },
  "google/gemini-3.1-flash-lite-image": {
    textIn: 0.25,
    imageIn: 0.25,
    textOut: 1.5,
    imageOut: 30,
  },
  "google/gemini-3-pro-image": {
    textIn: 2,
    imageIn: 2,
    textOut: 12,
    imageOut: 120,
  },
  "google/gemini-omni-1.2-flash": {
    textIn: 1.5,
    imageIn: 1.5,
    textOut: 9,
    imageOut: 0,
    videoOut: 12,
  },
  "google/gemini-omni-1.1-flash": {
    textIn: 1.5,
    imageIn: 1.5,
    textOut: 9,
    imageOut: 0,
    videoOut: 17.5,
  },
  "openai/gpt-6.1-sol": { textIn: 2, imageIn: 2, textOut: 10, imageOut: 0 },
  "openai/gpt-6-astra": { textIn: 10, imageIn: 10, textOut: 50, imageOut: 0 },
  "openai/gpt-6.1-terra": { textIn: 1, imageIn: 1, textOut: 5, imageOut: 0 },
  "openai/gpt-6-luna": { textIn: 0.1, imageIn: 0.1, textOut: 0.5, imageOut: 0 },
  "google/gemini-3.5-flash": {
    textIn: 1.5,
    imageIn: 1.5,
    textOut: 9,
    imageOut: 0,
  },
  "google/gemini-3.8-flash": {
    textIn: 0.75,
    imageIn: 0.75,
    textOut: 3.75,
    imageOut: 0,
    later: {
      from: "2027-01-01",
      textIn: 1.5,
      imageIn: 1.5,
      textOut: 7.5,
      imageOut: 0,
    },
  },
  "google/gemini-4-argon": {
    textIn: 2,
    imageIn: 2,
    textOut: 10,
    imageOut: 0,
    later: {
      from: "2026-12-01",
      textIn: 4,
      imageIn: 4,
      textOut: 20,
      imageOut: 0,
    },
  },
  "google/gemini-3.6-flash": {
    textIn: 0.75,
    imageIn: 0.75,
    textOut: 3.75,
    imageOut: 0,
    later: {
      from: "2027-01-01",
      textIn: 1.5,
      imageIn: 1.5,
      textOut: 7.5,
      imageOut: 0,
    },
  },
  "google/gemini-3.5-flash-lite": {
    textIn: 0.3,
    imageIn: 0.3,
    textOut: 2.5,
    imageOut: 0,
  },
};

const key = (model: { provider: string; model: string }) =>
  `${model.provider}/${model.model}`;

// A model's token prices today (or on `at`).
function tokenPrices(
  model: { provider: string; model: string },
  at: Date = new Date(),
): Prices | undefined {
  const p = TOKEN_PRICES[key(model)];
  if (p?.later && at.toISOString().slice(0, 10) >= p.later.from) return p.later;
  return p;
}

// $ per image output: [square, non-square] for each quality.
const OPENAI_OUTPUT: Record<string, Record<ImageQuality, [number, number]>> = {
  "gpt-image-2": {
    low: [0.006, 0.005],
    medium: [0.053, 0.041],
    high: [0.211, 0.165],
  },
  "gpt-image-1.5": {
    low: [0.009, 0.013],
    medium: [0.034, 0.05],
    high: [0.133, 0.2],
  },
  "gpt-image-1-mini": {
    low: [0.005, 0.006],
    medium: [0.011, 0.015],
    high: [0.036, 0.052],
  },
};

// GPT Image 2's output tokens at each of its own sizes (OPENAI_1K and
// OPENAI_2K), per quality; a portrait size and its landscape twin cost the
// same. The standard sizes are priced from the cost table (OPENAI_OUTPUT).
const EXACT_TOKENS: Record<string, Record<ImageQuality, number>> = {
  "1024x1280": { low: 173, medium: 1510, high: 6119 },
  "1056x1408": { low: 168, medium: 1507, high: 6026 },
  "1008x1792": { low: 138, medium: 1234, high: 4934 },
  "2048x2048": { low: 397, medium: 3568, high: 14272 },
  "1600x2000": { low: 271, medium: 2372, high: 9610 },
  "1344x2016": { low: 208, medium: 1809, high: 7234 },
  "1536x2048": { low: 247, medium: 2223, high: 8892 },
  "1152x2048": { low: 157, medium: 1413, high: 5650 },
};
const OPENAI_SIZE_TOKENS: Record<
  string,
  Record<string, Record<ImageQuality, number>>
> = {
  "gpt-image-2": Object.fromEntries(
    Object.entries(EXACT_TOKENS).flatMap(([size, tokens]) => {
      const [w, h] = size.split("x");
      return [
        [size, tokens],
        [`${h}x${w}`, tokens],
      ];
    }),
  ),
};

// $ per 2K image: 1,680 output tokens on Nano Banana 2.1 and 3 and 3.1 Flash
// Image; Gemini 3 Pro Image bills 1,120 at 1K and 2K alike.
const GOOGLE_PER_IMAGE_2K: Record<string, number> = {
  "gemini-nano-banana-2.1": 0.0504,
  "gemini-nano-banana-3": 0.0504,
  "gemini-3.1-flash-image": 0.101,
  "gemini-3-pro-image": 0.134,
};

// $ per 1K image (1,120 output tokens at the image rate).
const GOOGLE_PER_IMAGE: Record<string, number> = {
  "gemini-nano-banana-2.1": 0.0336,
  "gemini-nano-banana-3": 0.0336,
  "gemini-3.1-flash-image": 0.067,
  "gemini-3.1-flash-lite-image": 0.0336,
  "gemini-3-pro-image": 0.134,
};

// What a Gemini edit reads: the prompt and the reference (about 1,100 tokens
// per image), up to three more references at most.
const GOOGLE_INPUT_TOKENS = { typical: 1_800, max: 5_000 };
// What a Gemini image model thinks and writes beside the image, billed at its
// text rate: Nano Banana 2.1 wrote 986 tokens for one edit (2026-10-31).
const GOOGLE_BESIDE_TOKENS = { typical: 1_000, max: 2_000 };
// Nano Banana 3 wrote 922, 983, 2,099 and 3,204 (2026-12), and Google states
// no limit, so its most leaves half as much again over the dearest.
const GOOGLE_BESIDE_MEASURED: Record<string, typeof GOOGLE_BESIDE_TOKENS> = {
  "gemini-nano-banana-3": { typical: 1_800, max: 5_000 },
};

function round(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function imagePrice(model: {
  provider: string;
  model: string;
  quality?: ImageQuality;
}): ImagePrice | undefined {
  if (model.provider === "openai") {
    const rows = OPENAI_OUTPUT[model.model];
    if (!rows) return undefined;
    const quality = model.quality ?? DEFAULT_IMAGE_QUALITY;
    const [square, nonSquare] = rows[quality];
    return {
      provider: "openai",
      model: model.model,
      quality,
      output: { square, nonSquare },
      input: { typical: 0.01, max: 0.02 },
      beside: { typical: 0, max: 0 },
      confidence: "official",
    };
  }
  if (model.provider === "google") {
    const perImage = GOOGLE_PER_IMAGE[model.model];
    const tokens = tokenPrices(model);
    if (perImage === undefined || !tokens) return undefined;
    const beside = GOOGLE_BESIDE_MEASURED[model.model] ?? GOOGLE_BESIDE_TOKENS;
    return {
      provider: "google",
      model: model.model,
      quality: null,
      output: { square: perImage, nonSquare: perImage },
      input: {
        typical: round((GOOGLE_INPUT_TOKENS.typical * tokens.imageIn) / 1e6),
        max: round((GOOGLE_INPUT_TOKENS.max * tokens.imageIn) / 1e6),
      },
      beside: {
        typical: round((beside.typical * tokens.textOut) / 1e6),
        max: round((beside.max * tokens.textOut) / 1e6),
      },
      confidence: "official",
    };
  }
  return undefined;
}

export interface SceneEstimate {
  count: number;
  typical: number;
  max: number;
  quality: ImagePrice["quality"];
  confidence: ImagePrice["confidence"];
}

// Each further reference an edit reads (a material sample beside the
// product's reference) is about one more 1024 px image of input: ~1,024
// image tokens on gpt-image-2 (~$0.008, measured on the reference), ~1,100
// tokens on Gemini. Gemini's input max already allows three more.
const OPENAI_PER_REFERENCE = { typical: 0.009, max: 0.012 };
const GOOGLE_TOKENS_PER_REFERENCE = 1_100;

// One image's output on this model at this aspect, at the size it is sent
// at; null without a pinned price for that size. Gemini bills per image (1K
// whatever the aspect, or 2K); OpenAI by the size requested.
function imageOutput(
  model: {
    provider: string;
    model: string;
    quality?: ImageQuality;
    size?: ImageSize;
  },
  aspect: string | undefined,
  price: ImagePrice,
): number | null {
  if (model.provider === "google") {
    return sizeOn(model, aspect) === "2k"
      ? (GOOGLE_PER_IMAGE_2K[model.model] ?? null)
      : price.output.square;
  }
  const size = openaiSize(model, aspect);
  if (size === "1024x1024") return price.output.square;
  if (size === "1024x1536" || size === "1536x1024") {
    return price.output.nonSquare;
  }
  const tokens = OPENAI_SIZE_TOKENS[model.model]?.[size];
  const rate = tokenPrices(model)?.imageOut;
  if (!tokens || rate === undefined) return null;
  return round(
    (tokens[model.quality ?? DEFAULT_IMAGE_QUALITY] * rate) / 1_000_000,
  );
}

// What one generation at this model and aspect costs: output plus the edit's
// input allowance and what the model writes beside the image, with
// `references` further images read beside the reference. null when the model
// has no pinned price.
export function estimateGeneration(
  model: {
    provider: string;
    model: string;
    quality?: ImageQuality;
    size?: ImageSize;
  },
  aspect?: string,
  references = 0,
): { typical: number; max: number } | null {
  const price = imagePrice(model);
  if (!price) return null;
  const output = imageOutput(model, aspect, price);
  if (output === null) return null;
  const extra =
    references === 0
      ? { typical: 0, max: 0 }
      : price.provider === "openai"
        ? {
            typical: OPENAI_PER_REFERENCE.typical * references,
            max: OPENAI_PER_REFERENCE.max * references,
          }
        : {
            typical:
              (GOOGLE_TOKENS_PER_REFERENCE *
                references *
                (tokenPrices(model)?.imageIn ?? 0)) /
              1e6,
            max: 0,
          };
  return {
    typical: round(
      output + price.input.typical + price.beside.typical + extra.typical,
    ),
    max: round(output + price.input.max + price.beside.max + extra.max),
  };
}

// One generation per scene slot, at each slot's aspect. null when the model has
// no pinned price (the UI says so instead of guessing).
export function estimateScenes(
  slots: { aspect?: string; size?: ImageSize }[],
  model: { provider: string; model: string; quality?: ImageQuality },
  references = 0,
  // The look at each scene once it lands, when the maker has it on.
  look?: { typical: number; max: number } | null,
): SceneEstimate | null {
  const price = imagePrice(model);
  if (!price) return null;
  const each = slots.map((s) =>
    estimateGeneration({ ...model, size: s.size }, s.aspect, references),
  );
  const sum = (pick: (e: { typical: number; max: number }) => number) =>
    round(each.reduce((t, e) => t + (e ? pick(e) : 0), 0));
  return {
    count: slots.length,
    typical: sum((e) => e.typical + (look?.typical ?? 0)),
    max: sum((e) => e.max + (look?.max ?? 0)),
    quality: price.quality,
    confidence: price.confidence,
  };
}

// Video is priced by the second rendered, at a price per resolution. Gemini
// Omni 1.1 Flash (retired 2026-12-10) bills tokens: 5,792 video tokens a
// second at 720p, at $17.50 per 1M (Google's pricing page, 2026-10-30;
// measured exactly on 2026-10-31), so $0.1014 a second, plus its input and
// thinking, allowed per clip (measured 1,233 in and 352 thinking, $0.005).
// Omni 1.2 Flash bills $12 per 1M video tokens: 5,792 a second at 720p
// ($0.0695) and 8,688 at 1080p ($0.1043), with the same allowance per clip
// (Google's pricing page, 2026-12-11). Finished clips are costed from the
// usage Google reports. Omni 1.1 Flash (retired), Veo 3.1 (shut down) and
// Sora (retired) keep their rates so old outputs keep their cost.
const VIDEO_PER_SECOND: Record<
  string,
  Partial<Record<VideoResolution, number>>
> = {
  "google/gemini-omni-1.2-flash": { "720p": 0.0695, "1080p": 0.1043 },
  "google/gemini-omni-1.1-flash": { "720p": 0.1014 },
  "google/veo-3.1-generate-preview": { "720p": 0.4, "1080p": 0.4 },
  "google/veo-3.1-fast-generate-preview": { "720p": 0.1, "1080p": 0.12 },
  "google/veo-3.1-lite-generate-preview": { "720p": 0.05, "1080p": 0.08 },
  "openai/sora-2": { "720p": 0.1 },
  "openai/sora-2-pro": { "720p": 0.3 },
};

const VIDEO_PER_CLIP: Record<string, number> = {
  "google/gemini-omni-1.2-flash": 0.01,
  "google/gemini-omni-1.1-flash": 0.01,
};

// A video model's price per second at its resolution, for a picker; null
// when it has no pinned price there.
export function videoRate(model: {
  provider: string;
  model: string;
  resolution?: VideoResolution;
}): number | null {
  const resolution = model.resolution ?? DEFAULT_VIDEO_RESOLUTION;
  return VIDEO_PER_SECOND[key(model)]?.[resolution] ?? null;
}

// What `seconds` of video cost on this model at its resolution; null when it
// has no pinned price there.
export function videoCost(
  model: { provider: string; model: string; resolution?: VideoResolution },
  seconds: number,
): number | null {
  const resolution = model.resolution ?? DEFAULT_VIDEO_RESOLUTION;
  const perSecond = VIDEO_PER_SECOND[key(model)]?.[resolution];
  if (perSecond === undefined) return null;
  return round(perSecond * seconds + (VIDEO_PER_CLIP[key(model)] ?? 0));
}

// The line kept with a clip its provider answered with another model that
// Kiln cannot cost: one priced by the second at other resolutions only, or
// one with no price at all. Such a clip counts at its estimate.
export function unpricedClipNote(
  asked: { provider: string; model: string },
  ran: { provider: string; model: string; resolution?: VideoResolution },
): string {
  const resolution = ran.resolution ?? DEFAULT_VIDEO_RESOLUTION;
  const provider = ProviderId.safeParse(asked.provider);
  const who = provider.success
    ? PROVIDER_LABELS[provider.data]
    : asked.provider;
  const why = VIDEO_PER_SECOND[key(ran)]
    ? `which has no price at ${resolution} in Kiln`
    : "which Kiln has no price for";
  return `${who} answered ${modelLabel(asked)} with ${modelLabel(ran)}, ${why}: this clip counts at its estimate.`;
}

// What one video of this length costs, before it is made: null when the model
// has no pinned price at that resolution or does not render that length there.
// Billing is by the seconds rendered, so the estimate is also the cost of a
// finished video.
export function estimateVideo(
  model: { provider: string; model: string; resolution?: VideoResolution },
  seconds: number,
): number | null {
  const resolution = model.resolution ?? DEFAULT_VIDEO_RESOLUTION;
  const lengths = modelEntry(model)?.seconds?.[resolution];
  if (!lengths?.includes(seconds)) return null;
  return videoCost(model, seconds);
}

// Token usage reported by the provider: what a finished call actually cost.
// `outputTokens` is the model's main output — the image of an image model, the
// text (thinking included) of a text model; `outputTextTokens` is the text and
// thinking an image model writes beside its image.
export interface GenerationUsage {
  inputTextTokens: number;
  inputImageTokens: number;
  outputTokens: number;
  outputTextTokens?: number;
}

export function costFromUsage(
  model: { provider: string; model: string },
  usage: GenerationUsage,
): number | null {
  const p = tokenPrices(model);
  if (!p) return null;
  const kind = modelEntry(model)?.kind;
  const input =
    usage.inputTextTokens * p.textIn + usage.inputImageTokens * p.imageIn;
  const output =
    kind === "text"
      ? usage.outputTokens * p.textOut
      : usage.outputTokens *
          (kind === "video" ? (p.videoOut ?? 0) : p.imageOut) +
        (usage.outputTextTokens ?? 0) * p.textOut;
  return (input + output) / 1_000_000;
}

// What each text call may read and write: the adapters send the output cap
// (`max_output_tokens` / `maxOutputTokens`, thinking included) and the cap
// reservation prices both, so a text call's cost is bounded before it runs.
export const TEXT_CALL_BUDGETS = {
  // The prompt and one product photo.
  vision: { inputTokens: 4_000, outputTokens: 3_000 },
  // The prompt, the understanding and the slots; one direction per slot.
  artDirection: { inputTokens: 3_000, outputTokens: 6_000 },
  // The prompt and one product photo; a short product draft.
  productDraft: { inputTokens: 4_000, outputTokens: 2_000 },
  // The spec, the rules and the free draft; a title, a description, 13 tags.
  listingCopy: { inputTokens: 3_000, outputTokens: 3_000 },
  // The product form, each field with its use; a few suggestions and checks.
  productReview: { inputTokens: 3_000, outputTokens: 2_000 },
  // The prompt and one finished scene; a short list of what looks impossible.
  sceneLook: { inputTokens: 3_000, outputTokens: 1_500 },
  // One step of a chat turn: the instructions, Kiln's tools and the
  // conversation (old images left out); a reply or a tool call.
  chatTurn: { inputTokens: 20_000, outputTokens: 2_000 },
  // One step of a turn the maker asked to plan first.
  chatPlan: { inputTokens: 20_000, outputTokens: 4_000 },
} as const;
export type TextCallKind = keyof typeof TEXT_CALL_BUDGETS;

// A text call's allowance on a model at an effort: the output (thinking
// included) grows with the level the model runs at, up to the most it writes.
// At low it is the budget above.
export function textBudget(
  kind: TextCallKind,
  model: { provider: string; model: string },
  effort: Effort = DEFAULT_EFFORT,
): { inputTokens: number; outputTokens: number } {
  const base = TEXT_CALL_BUDGETS[kind];
  const most = modelEntry(model)?.maxOutput ?? Number.POSITIVE_INFINITY;
  return {
    inputTokens: base.inputTokens,
    outputTokens: Math.min(
      base.outputTokens * effortScale(effortOn(model, effort)),
      most,
    ),
  };
}

// The most a text call (vision, art direction) can cost: its input allowance
// and the output cap it is sent with (`max_output_tokens`, thinking included).
export function textEstimate(
  model: { provider: string; model: string },
  budget: { inputTokens: number; outputTokens: number },
): number | null {
  if (modelEntry(model)?.kind !== "text") return null;
  const p = tokenPrices(model);
  if (!p) return null;
  return round(
    (budget.inputTokens * Math.max(p.textIn, p.imageIn) +
      budget.outputTokens * p.textOut) /
      1_000_000,
  );
}

// What a look at a finished scene costs on a text model, at low effort: the
// typical from the calls measured on 2026-11-12 (about 1,500 tokens in and 300
// out), the max its allowance. null when the model has no pinned price.
const SCENE_LOOK_TYPICAL = { inputTokens: 1_500, outputTokens: 300 };

export function sceneLookEstimate(model: {
  provider: string;
  model: string;
}): { typical: number; max: number } | null {
  const max = textEstimate(model, textBudget("sceneLook", model, "low"));
  const typical = textEstimate(model, SCENE_LOOK_TYPICAL);
  if (max === null || typical === null) return null;
  return { typical: Math.min(typical, max), max };
}

// Whether a model has a pinned price for what Kiln would ask of it: an image
// at its quality, a video at some length at its resolution, a text call.
export function modelPriced(
  model: {
    provider: string;
    model: string;
    quality?: ImageQuality;
    resolution?: VideoResolution;
  },
  kind: "image" | "video" | "text",
): boolean {
  if (kind === "image") return imagePrice(model) !== undefined;
  if (kind === "text") {
    return textEstimate(model, { inputTokens: 1, outputTokens: 1 }) !== null;
  }
  const resolution = model.resolution ?? DEFAULT_VIDEO_RESOLUTION;
  return (modelEntry(model)?.seconds?.[resolution] ?? []).some(
    (s) => estimateVideo(model, s) !== null,
  );
}

// Money in whole micro-dollars (no float drift in sums and comparisons).
export const toMicros = (usd: number): number => Math.round(usd * 1_000_000);
export const fromMicros = (micros: number): number => micros / 1_000_000;

// The monthly cap check: what was spent this month, what is already queued or
// running (reserved at its estimated max), and the new request must fit.
export function canAfford(input: {
  spentMicros: number;
  reservedMicros: number;
  requestMicros: number;
  capMicros: number;
}): boolean {
  return (
    input.spentMicros + input.reservedMicros + input.requestMicros <=
    input.capMicros
  );
}
