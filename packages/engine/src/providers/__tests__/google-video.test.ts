import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARGON_FREE_TIER } from "@/domain/__tests__/fixtures/google-quota";
import { quotaOut } from "@/domain/queue";

const create = vi.fn();
const get = vi.fn();
const cancel = vi.fn(async () => ({}));
const remove = vi.fn(async () => ({}));
const removeFile = vi.fn(async () => ({}));
const storeAsset = vi.fn(async () => "https://store/v.mp4");
const frameSizedTo = vi.fn(async () => Buffer.from("framed"));

vi.mock("@/providers/google/client", () => ({
  hasGoogleKey: () => true,
  googleApiKey: () => "test-key",
  getGenAI: () => ({
    interactions: { create, get, cancel, delete: remove },
    files: { delete: removeFile },
  }),
}));
vi.mock("@/providers/asset-bytes", () => ({
  fetchAsset: async () => ({
    bytes: Buffer.from("frame"),
    base64: "",
    mime: "image/png",
  }),
  storeAsset,
}));
vi.mock("@/providers/frame", () => ({
  isFetchable: () => true,
  frameSizedTo,
  startFrameStandIn: async () => ({
    bytes: new Uint8Array(),
    mime: "image/png",
  }),
}));

const { googleVideoProvider, VIDEO_POLL_DEADLINE_MS } = await import(
  "@/providers/google/video"
);

const input = {
  startFrameAssetId: "https://store/scene.png",
  prompt: "Product video.",
  motion: "a subtle, slow push-in toward the product",
  durationSec: 5,
  negative: "text, people, speech, music",
  model: {
    provider: "google" as const,
    model: "gemini-omni-1.2-flash",
    aspect: "9:16",
    resolution: "720p" as const,
  },
};
const at1080 = { ...input.model, resolution: "1080p" as const };
const RETIRED =
  "Gemini Omni 1.1 Flash was retired on 2026-12-10: Google answers it with Gemini Omni 1.2 Flash — pick that or another video model.";

const FILE =
  "https://generativelanguage.googleapis.com/v1beta/files/yqjinyacwobk:download?alt=media";
// What Google answered for a 5 s 720p clip on 2026-10-31.
const USAGE = {
  total_tokens: 30545,
  total_input_tokens: 1233,
  input_tokens_by_modality: [
    { modality: "text", tokens: 133 },
    { modality: "image", tokens: 1100 },
  ],
  total_output_tokens: 28960,
  output_tokens_by_modality: [{ modality: "video", tokens: 28960 }],
  total_thought_tokens: 352,
};
const running = { id: "i-1", status: "in_progress" };
const completed = {
  id: "i-1",
  status: "completed",
  usage: USAGE,
  output_video: { type: "video", uri: FILE },
};

const fetchMock = vi.fn(async () => new Response(Buffer.from("mp4")));

beforeEach(() => {
  vi.useFakeTimers();
  create.mockReset();
  get.mockReset();
  fetchMock.mockImplementation(async () => new Response(Buffer.from("mp4")));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function settled<T>(promise: Promise<T> | undefined, ms = 30_000) {
  const caught = (promise ?? Promise.resolve(undefined)).catch(
    (e: unknown) => e,
  );
  await vi.advanceTimersByTimeAsync(ms);
  return caught;
}

describe("Gemini Omni animateBytes (the queue's video)", () => {
  it("sends the frame, the prompt and the format once, polls, downloads, forgets the render and stores nothing", async () => {
    const order: string[] = [];
    create.mockImplementationOnce(async () => {
      order.push("create");
      return running;
    });
    get.mockResolvedValue(completed);
    const clip = await settled(
      googleVideoProvider.animateBytes?.(input, {
        beforeCall: async () => {
          order.push("mark");
        },
      }),
    );
    expect(order).toEqual(["mark", "create"]);
    expect(frameSizedTo).toHaveBeenCalledWith(expect.anything(), 720, 1280);
    const [request, options] = create.mock.calls[0];
    expect(options).toEqual({ maxRetries: 0, timeout: 120_000 });
    expect(request).toMatchObject({
      model: "gemini-omni-1.2-flash",
      response_modalities: ["video"],
      response_format: {
        type: "video",
        aspect_ratio: "9:16",
        resolution: "720p",
        duration: "5s",
        delivery: "uri",
      },
      background: true,
    });
    // In the background the SDK never continues a render in new interactions,
    // and it refuses an explicit automatic_continuation: false beside it.
    expect(request).not.toHaveProperty("automatic_continuation");
    expect(request.input[0]).toEqual({
      type: "image",
      data: Buffer.from("framed").toString("base64"),
      mime_type: "image/png",
    });
    expect(request.input[1].text).toBe(
      "Product video. Motion: a subtle, slow push-in toward the product. Avoid: text, people, speech, music.",
    );
    expect(get).toHaveBeenCalledWith(
      "i-1",
      {},
      { maxRetries: 0, timeout: 30_000 },
    );
    expect(fetchMock).toHaveBeenCalledWith(FILE, {
      headers: { "x-goog-api-key": "test-key" },
      redirect: "follow",
    });
    expect(clip).toMatchObject({
      model: "gemini-omni-1.2-flash",
      seconds: 5,
      mime: "video/mp4",
      usage: {
        inputTextTokens: 133,
        inputImageTokens: 1100,
        outputTokens: 28960,
        outputTextTokens: 352,
      },
    });
    expect(remove).toHaveBeenCalledWith("i-1", {}, { maxRetries: 0 });
    expect(removeFile).toHaveBeenCalledWith({ name: "files/yqjinyacwobk" });
    expect(storeAsset).not.toHaveBeenCalled();
  });

  it("16:9 crops the frame landscape; a length it does not render is refused before any call, nothing marked", async () => {
    create.mockResolvedValue(completed);
    await settled(
      googleVideoProvider.animateBytes?.({
        ...input,
        model: { ...input.model, aspect: "16:9" },
      }),
    );
    expect(frameSizedTo).toHaveBeenCalledWith(expect.anything(), 1280, 720);
    expect(create.mock.calls[0][0].response_format.aspect_ratio).toBe("16:9");
    create.mockClear();
    const marked = vi.fn(async () => {});
    await expect(
      googleVideoProvider.animateBytes?.(
        { ...input, durationSec: 16 },
        { beforeCall: marked },
      ),
    ).rejects.toThrow(
      "Gemini Omni 1.2 Flash renders 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15 s at 720p, not 16 s.",
    );
    await expect(
      googleVideoProvider.animateBytes?.(
        { ...input, model: at1080, durationSec: 2 },
        { beforeCall: marked },
      ),
    ).rejects.toThrow(
      "Gemini Omni 1.2 Flash renders 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15 s at 1080p, not 2 s.",
    );
    expect(marked).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("asks Omni 1.2 for 1080p and 15 s with a 1080x1920 start frame, once, never retried", async () => {
    const order: string[] = [];
    create.mockImplementationOnce(async () => {
      order.push("create");
      return completed;
    });
    await settled(
      googleVideoProvider.animateBytes?.(
        { ...input, model: at1080, durationSec: 15 },
        {
          beforeCall: async () => {
            order.push("mark");
          },
        },
      ),
    );
    expect(order).toEqual(["mark", "create"]);
    expect(frameSizedTo).toHaveBeenCalledWith(expect.anything(), 1080, 1920);
    expect(create).toHaveBeenCalledTimes(1);
    const [request, options] = create.mock.calls[0];
    expect(options).toEqual({ maxRetries: 0, timeout: 120_000 });
    expect(request).toMatchObject({
      model: "gemini-omni-1.2-flash",
      response_format: {
        type: "video",
        aspect_ratio: "9:16",
        resolution: "1080p",
        duration: "15s",
      },
    });
  });

  it("a landscape 1080p frame is 1920x1080", async () => {
    create.mockResolvedValue(completed);
    await settled(
      googleVideoProvider.animateBytes?.({
        ...input,
        model: { ...at1080, aspect: "16:9" },
        durationSec: 3,
      }),
    );
    expect(frameSizedTo).toHaveBeenCalledWith(expect.anything(), 1920, 1080);
    expect(create.mock.calls[0][0].response_format).toMatchObject({
      aspect_ratio: "16:9",
      resolution: "1080p",
      duration: "3s",
    });
  });

  it("refuses Omni 1.1 Flash before any call, in words, instead of swapping it", async () => {
    const marked = vi.fn(async () => {});
    const omni11 = { ...input.model, model: "gemini-omni-1.1-flash" };
    await expect(
      googleVideoProvider.animateBytes?.(
        { ...input, model: omni11 },
        { beforeCall: marked },
      ),
    ).rejects.toThrow(RETIRED);
    await expect(
      googleVideoProvider.animate({ ...input, model: omni11 }),
    ).rejects.toThrow(RETIRED);
    expect(marked).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("a clip records the model Google answered with, not the one asked for", async () => {
    create.mockResolvedValue({ ...completed, model: "gemini-omni-1.3-flash" });
    const clip = await settled(googleVideoProvider.animateBytes?.(input));
    expect(clip).toMatchObject({
      model: "gemini-omni-1.3-flash",
      usage: { outputTokens: 28960 },
    });
    expect(create.mock.calls[0]?.[0].model).toBe("gemini-omni-1.2-flash");
  });

  it("with no model in the answer, the clip names the model asked for", async () => {
    create.mockResolvedValue(completed);
    const clip = await settled(googleVideoProvider.animateBytes?.(input));
    expect(clip).toMatchObject({ model: "gemini-omni-1.2-flash" });
  });

  it("an answer naming the model asked for with a models/ prefix is that model, not a switch", async () => {
    create.mockResolvedValue({
      ...completed,
      model: "models/gemini-omni-1.2-flash",
    });
    const clip = await settled(googleVideoProvider.animateBytes?.(input));
    expect(clip).toMatchObject({ model: "gemini-omni-1.2-flash" });
  });

  it("an answer naming another model with a models/ prefix records that model without it", async () => {
    create.mockResolvedValue({
      ...completed,
      model: "models/gemini-omni-1.3-flash",
    });
    const clip = await settled(googleVideoProvider.animateBytes?.(input));
    expect(clip).toMatchObject({ model: "gemini-omni-1.3-flash" });
  });

  it.each([
    ["an empty id", ""],
    ["a bare prefix", "models/"],
    ["capitals and a space", "Gemini Omni 1.3"],
    ["a line break", "gemini-omni-1.3-flash\nREADME"],
    ["a path", "gemini/../omni"],
    ["an id longer than 64 characters", `g${"a".repeat(64)}`],
    ["a leading dot", ".gemini-omni"],
  ])(
    "an answered id that is not a model id (%s) is ignored, and the clip names the model asked for",
    async (_case, model) => {
      create.mockResolvedValue({ ...completed, model });
      const clip = await settled(googleVideoProvider.animateBytes?.(input));
      expect(clip).toMatchObject({ model: "gemini-omni-1.2-flash" });
    },
  );

  it("a finished render with no video and nothing rendered is a refusal with a status", async () => {
    create.mockResolvedValue({
      id: "i-2",
      status: "completed",
      output_text: "I can't make this video.",
      usage: {
        ...USAGE,
        total_output_tokens: 0,
        output_tokens_by_modality: [],
      },
    });
    await expect(
      settled(googleVideoProvider.animateBytes?.(input)),
    ).resolves.toMatchObject({
      name: "VideoRefused",
      status: 422,
      message:
        "Gemini Omni made no video: I can't make this video.. No video was billed.",
    });
    expect(remove).toHaveBeenCalledWith("i-2", {}, { maxRetries: 0 });
  });

  it("a failure with nothing rendered was answered; one after rendering may be charged", async () => {
    create.mockResolvedValue({ id: "i-3", status: "failed" });
    expect(
      await settled(googleVideoProvider.animateBytes?.(input)),
    ).toMatchObject({
      status: 502,
      message: "Gemini Omni could not render the video (failed).",
    });
    create.mockResolvedValue({ id: "i-4", status: "incomplete", usage: USAGE });
    const error = await settled(googleVideoProvider.animateBytes?.(input));
    expect(String(error)).toMatch(
      /stopped \(incomplete\) after rendering; it may still be charged/,
    );
    expect((error as { status?: unknown }).status).toBeUndefined();
  });

  it("polls through a blip, and at the deadline cancels the render and throws without a status", async () => {
    create.mockResolvedValue(running);
    get
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockResolvedValue(running);
    const error = await settled(
      googleVideoProvider.animateBytes?.(input),
      VIDEO_POLL_DEADLINE_MS + 20_000,
    );
    expect(String(error)).toMatch(/did not finish within 10 minutes/);
    expect((error as { status?: unknown }).status).toBeUndefined();
    expect(get.mock.calls.length).toBeGreaterThan(10);
    expect(cancel).toHaveBeenCalledWith("i-1", {}, { maxRetries: 0 });
  });

  it("three poll errors in a row lose track of the render, without a status", async () => {
    create.mockResolvedValue(running);
    get.mockRejectedValue(new Error("socket hang up"));
    const error = await settled(
      googleVideoProvider.animateBytes?.(input),
      60_000,
    );
    expect(String(error)).toMatch(/Lost track of the Gemini Omni render/);
    expect((error as { status?: unknown }).status).toBeUndefined();
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("a download that keeps failing says it was paid, and still forgets the render", async () => {
    create.mockResolvedValue(completed);
    fetchMock.mockResolvedValue(new Response("", { status: 500 }));
    expect(
      String(await settled(googleVideoProvider.animateBytes?.(input))),
    ).toMatch(/could not be downloaded.*it was paid/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(remove).toHaveBeenCalled();
  });

  it("a refused create keeps its status and body, so Kiln reads what ran out", async () => {
    const quota = Object.assign(
      new Error(`429 ${JSON.stringify(ARGON_FREE_TIER)}`),
      { status: 429 },
    );
    create.mockRejectedValue(quota);
    const error = await settled(googleVideoProvider.animateBytes?.(input));
    expect(error).toBe(quota);
    expect(quotaOut(error)).toMatchObject({ kind: "model" });
    expect(get).not.toHaveBeenCalled();
  });
});

describe("Gemini Omni animate (the studio's video)", () => {
  it("stores the clip and carries its usage", async () => {
    create.mockResolvedValue(completed);
    const result = await settled(googleVideoProvider.animate(input));
    expect(storeAsset).toHaveBeenCalledWith(
      expect.anything(),
      "video/mp4",
      "videos",
    );
    expect(result).toMatchObject({
      provider: "google",
      model: "gemini-omni-1.2-flash",
      usage: { outputTokens: 28960 },
    });
  });

  it("names the model Google answered with", async () => {
    create.mockResolvedValue({ ...completed, model: "gemini-omni-1.3-flash" });
    const result = await settled(googleVideoProvider.animate(input));
    expect(result).toMatchObject({
      provider: "google",
      model: "gemini-omni-1.3-flash",
    });
  });

  it("names the model asked for when the answer adds a models/ prefix or is not a model id", async () => {
    create.mockResolvedValue({
      ...completed,
      model: "models/gemini-omni-1.2-flash",
    });
    expect(await settled(googleVideoProvider.animate(input))).toMatchObject({
      model: "gemini-omni-1.2-flash",
    });
    create.mockResolvedValue({ ...completed, model: "Omni <b>1.3</b>" });
    expect(await settled(googleVideoProvider.animate(input))).toMatchObject({
      model: "gemini-omni-1.2-flash",
    });
  });
});
