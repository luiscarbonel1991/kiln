import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ keyed: true }));
const generateContent = vi.fn();
const storeAsset = vi.fn(async () => "https://store/x.png");
const fetchAsset = vi.fn(async () => {
  throw new Error("a setting fetches nothing");
});

vi.mock("@/providers/google/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasGoogleKey: () => state.keyed,
  getGenAI: () => ({ models: { generateContent } }),
}));
vi.mock("@/providers/asset-bytes", () => ({ fetchAsset, storeAsset }));

const input = {
  prompt: "a real photograph of a place",
  negative: "text, logos, people",
  model: {
    provider: "google" as const,
    model: "gemini-3.1-flash-image",
    aspect: "4:5",
    guidance: 7.5,
    strength: 0.65,
  },
  marker: { w: 5, h: 3 },
};

const answer = (parts: unknown[], extra: Record<string, unknown> = {}) => ({
  candidates: [{ content: { parts } }],
  usageMetadata: {
    promptTokenCount: 300,
    promptTokensDetails: [{ modality: "TEXT", tokenCount: 300 }],
    candidatesTokenCount: 1150,
    candidatesTokensDetails: [
      { modality: "IMAGE", tokenCount: 1120 },
      { modality: "TEXT", tokenCount: 30 },
    ],
  },
  ...extra,
});
const image = () =>
  answer([{ inlineData: { data: Buffer.from("image").toString("base64") } }]);

const pngSize = (bytes: Uint8Array) => {
  const b = Buffer.from(bytes);
  expect(b.subarray(1, 4).toString("latin1")).toBe("PNG");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
};

beforeEach(() => {
  vi.clearAllMocks();
  state.keyed = true;
});

describe("google generateBytes (the queue's text-to-image)", () => {
  it("returns bytes and the provider's usage, stores nothing, bounded by the queue's timeout and never retried by the SDK", async () => {
    const { googleImageProvider } = await import("@/providers/google/image");
    generateContent.mockResolvedValue(image());
    const result = await googleImageProvider.generateBytes?.(input, {
      timeoutMs: 180_000,
    });
    expect(Buffer.from(result?.bytes ?? []).toString()).toBe("image");
    expect(result?.model).toBe("gemini-3.1-flash-image");
    expect(result?.usage).toMatchObject({
      inputTextTokens: 300,
      inputImageTokens: 0,
      outputTokens: 1120,
    });
    expect(generateContent).toHaveBeenCalledTimes(1);
    const call = generateContent.mock.calls[0][0];
    expect(call.config.httpOptions).toEqual({ timeout: 180_000 });
    expect(call.config.automaticContinuation).toBe(false);
    expect(storeAsset).not.toHaveBeenCalled();
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it("asks for the 2K size of the frame's aspect where the model offers it, else 1K", async () => {
    const { googleImageProvider } = await import("@/providers/google/image");
    generateContent.mockResolvedValue(image());
    const big = { ...input, model: { ...input.model, size: "2k" as const } };
    await googleImageProvider.generateBytes?.(big, { timeoutMs: 1000 });
    expect(generateContent.mock.calls[0][0].config.imageConfig).toEqual({
      aspectRatio: "3:4",
      imageSize: "2K",
    });
    await googleImageProvider.generateBytes?.(
      {
        ...big,
        model: { ...big.model, model: "gemini-3.1-flash-lite-image" },
      },
      { timeoutMs: 1000 },
    );
    expect(generateContent.mock.calls[1][0].config.imageConfig).toEqual({
      aspectRatio: "3:4",
    });
  });

  it("sends the prompt with what to avoid, and no image", async () => {
    const { googleImageProvider } = await import("@/providers/google/image");
    generateContent.mockResolvedValue(image());
    await googleImageProvider.generateBytes?.(input, { timeoutMs: 1000 });
    const call = generateContent.mock.calls[0][0];
    expect(call.model).toBe("gemini-3.1-flash-image");
    expect(call.contents).toBe(
      "a real photograph of a place\nAvoid: text, logos, people",
    );
    expect(JSON.stringify(call.contents)).not.toContain("inlineData");
  });

  it("beforeCall runs right before the paid request; if it throws, none is made", async () => {
    const { googleImageProvider } = await import("@/providers/google/image");
    const order: string[] = [];
    generateContent.mockImplementation(async () => {
      order.push("call");
      return image();
    });
    await googleImageProvider.generateBytes?.(input, {
      timeoutMs: 1000,
      beforeCall: async () => {
        order.push("mark");
      },
    });
    expect(order).toEqual(["mark", "call"]);
    generateContent.mockClear();
    await expect(
      googleImageProvider.generateBytes?.(input, {
        timeoutMs: 1000,
        beforeCall: async () => {
          throw new Error("canceled");
        },
      }),
    ).rejects.toThrow("canceled");
    expect(generateContent).not.toHaveBeenCalled();
  });

  it("an answer without an image keeps its usage and says why", async () => {
    const { googleImageProvider } = await import("@/providers/google/image");
    generateContent.mockResolvedValue(
      answer([], { promptFeedback: { blockReason: "IMAGE_SAFETY" } }),
    );
    const result = await googleImageProvider.generateBytes?.(input, {
      timeoutMs: 1000,
    });
    expect(result?.bytes).toBeNull();
    expect(result?.usage?.outputTokens).toBe(1120);
    expect(result?.refusal).toBe("Gemini returned no image: IMAGE_SAFETY");
  });

  it("refuses a model Kiln does not offer before any call", async () => {
    const { googleImageProvider } = await import("@/providers/google/image");
    await expect(
      googleImageProvider.generateBytes?.(
        { ...input, model: { ...input.model, model: "gemini-9-image" } },
        { timeoutMs: 1000 },
      ),
    ).rejects.toMatchObject({ name: "ModelRefused" });
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe("google generateBytes without a key", () => {
  beforeEach(() => {
    vi.resetModules();
    state.keyed = false;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("in a mock run it marks its call, draws a setting and reports mock usage; KILN_MOCK_FAIL answers as a provider that is down", async () => {
    vi.stubEnv("KILN_PROVIDERS", "mock");
    const { googleImageProvider } = await import("@/providers/google/image");
    const marks: string[] = [];
    const beforeCall = async () => {
      marks.push("mark");
    };
    const result = await googleImageProvider.generateBytes?.(
      { ...input, model: { ...input.model, aspect: "1:1", size: "2k" } },
      { timeoutMs: 1000, beforeCall },
    );
    expect(marks).toEqual(["mark"]);
    expect(result?.mime).toBe("image/png");
    // The same size as OpenAI's mock for the aspect asked at 2K.
    expect(pngSize(result?.bytes ?? new Uint8Array())).toEqual({
      width: 2048,
      height: 2048,
    });
    expect(result?.usage?.outputTokens).toBeGreaterThan(0);
    expect(result?.usage?.inputImageTokens ?? 0).toBe(0);
    expect(generateContent).not.toHaveBeenCalled();
    expect(storeAsset).not.toHaveBeenCalled();

    vi.resetModules();
    vi.stubEnv("KILN_MOCK_FAIL", "google");
    const down = (await import("@/providers/google/image")).googleImageProvider;
    marks.length = 0;
    await expect(
      down.generateBytes?.(input, { timeoutMs: 1000, beforeCall }),
    ).rejects.toMatchObject({ status: 503 });
    expect(marks).toEqual([]);
    expect(generateContent).not.toHaveBeenCalled();
  });
});
