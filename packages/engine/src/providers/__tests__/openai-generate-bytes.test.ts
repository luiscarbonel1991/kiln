import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ keyed: true }));
const generate = vi.fn();
const edit = vi.fn();
const storeAsset = vi.fn();

vi.mock("@/providers/openai/client", () => ({
  hasOpenAIKey: () => state.keyed,
  getOpenAI: () => ({ images: { generate, edit } }),
}));
vi.mock("@/providers/asset-bytes", () => ({
  fetchAsset: vi.fn(async () => {
    throw new Error("a setting fetches nothing");
  }),
  storeAsset,
}));

const input = {
  prompt: "a real photograph of a place",
  negative: "text, logos, people",
  model: {
    provider: "openai" as const,
    model: "gpt-image-2",
    aspect: "4:5",
    guidance: 7.5,
    strength: 0.65,
  },
  marker: { w: 5, h: 3 },
};
const image = { data: [{ b64_json: Buffer.from("image").toString("base64") }] };

// A PNG's own width and height, from its header.
const pngSize = (bytes: Uint8Array) => {
  const b = Buffer.from(bytes);
  expect(b.subarray(1, 4).toString("latin1")).toBe("PNG");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
};

beforeEach(() => {
  vi.clearAllMocks();
  state.keyed = true;
});

describe("openai generateBytes (the queue's text-to-image)", () => {
  it("returns bytes and the provider's usage, stores nothing, bounded by the queue's timeout and never retried by the SDK", async () => {
    const { openaiImageProvider } = await import("@/providers/openai/image");
    generate.mockResolvedValue({
      ...image,
      usage: {
        input_tokens: 240,
        input_tokens_details: { image_tokens: 0, text_tokens: 240 },
        output_tokens: 4200,
      },
    });
    const result = await openaiImageProvider.generateBytes?.(input, {
      timeoutMs: 180_000,
    });
    expect(Buffer.from(result?.bytes ?? []).toString()).toBe("image");
    expect(result?.mime).toBe("image/png");
    expect(result?.model).toBe("gpt-image-2");
    expect(result?.usage).toEqual({
      inputTextTokens: 240,
      inputImageTokens: 0,
      outputTokens: 4200,
    });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][1]).toEqual({
      timeout: 180_000,
      maxRetries: 0,
    });
    expect(edit).not.toHaveBeenCalled();
    expect(storeAsset).not.toHaveBeenCalled();
  });

  it("asks for the 2K size of the frame's aspect, else 1K, and refuses a retired model", async () => {
    const { openaiImageProvider } = await import("@/providers/openai/image");
    generate.mockResolvedValue(image);
    const big = { ...input, model: { ...input.model, size: "2k" as const } };
    await openaiImageProvider.generateBytes?.(big, { timeoutMs: 1000 });
    expect(generate.mock.calls[0][0].size).toBe("1600x2000");
    await openaiImageProvider.generateBytes?.(
      { ...big, model: { ...big.model, aspect: "1:1" } },
      { timeoutMs: 1000 },
    );
    expect(generate.mock.calls[1][0].size).toBe("2048x2048");
    // An aspect without a 2K size.
    await openaiImageProvider.generateBytes?.(
      { ...big, model: { ...big.model, aspect: "21:9" } },
      { timeoutMs: 1000 },
    );
    expect(generate.mock.calls[2][0].size).toBe("1024x1024");
    await expect(
      openaiImageProvider.generateBytes?.(
        { ...big, model: { ...big.model, model: "gpt-image-1.5" } },
        { timeoutMs: 1000 },
      ),
    ).rejects.toThrow("was shut down on 2026-12-01");
    expect(generate).toHaveBeenCalledTimes(3);
  });

  it("sends the prompt with what to avoid, and no image", async () => {
    const { openaiImageProvider } = await import("@/providers/openai/image");
    generate.mockResolvedValue(image);
    await openaiImageProvider.generateBytes?.(input, { timeoutMs: 1000 });
    const sent = generate.mock.calls[0][0];
    expect(sent).toMatchObject({
      model: "gpt-image-2",
      prompt: "a real photograph of a place\nAvoid: text, logos, people",
      quality: "medium",
    });
    expect(sent).not.toHaveProperty("image");
    await openaiImageProvider.generateBytes?.(
      { ...input, negative: "" },
      { timeoutMs: 1000 },
    );
    expect(generate.mock.calls[1][0].prompt).toBe(
      "a real photograph of a place",
    );
  });

  it("beforeCall runs right before the paid request; if it throws, none is made", async () => {
    const { openaiImageProvider } = await import("@/providers/openai/image");
    const order: string[] = [];
    generate.mockImplementation(async () => {
      order.push("generate");
      return image;
    });
    await openaiImageProvider.generateBytes?.(input, {
      timeoutMs: 1000,
      beforeCall: async () => {
        order.push("mark");
      },
    });
    expect(order).toEqual(["mark", "generate"]);

    generate.mockClear();
    await expect(
      openaiImageProvider.generateBytes?.(input, {
        timeoutMs: 1000,
        beforeCall: async () => {
          throw new Error("lease lost");
        },
      }),
    ).rejects.toThrow("lease lost");
    expect(generate).not.toHaveBeenCalled();
  });

  it("an answer without an image keeps its usage and says why", async () => {
    const { openaiImageProvider } = await import("@/providers/openai/image");
    generate.mockResolvedValue({
      data: [],
      usage: { input_tokens: 10, output_tokens: 20 },
    });
    const result = await openaiImageProvider.generateBytes?.(input, {
      timeoutMs: 1000,
    });
    expect(result?.bytes).toBeNull();
    expect(result?.usage?.outputTokens).toBe(20);
  });

  it("refuses a model Kiln does not offer before any call", async () => {
    const { openaiImageProvider } = await import("@/providers/openai/image");
    await expect(
      openaiImageProvider.generateBytes?.(
        { ...input, model: { ...input.model, model: "gpt-image-9" } },
        { timeoutMs: 1000 },
      ),
    ).rejects.toMatchObject({ name: "ModelRefused" });
    expect(generate).not.toHaveBeenCalled();
  });
});

describe("openai generateBytes without a key", () => {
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
    const { openaiImageProvider } = await import("@/providers/openai/image");
    const marks: string[] = [];
    const beforeCall = async () => {
      marks.push("mark");
    };
    const result = await openaiImageProvider.generateBytes?.(
      { ...input, model: { ...input.model, size: "2k" as const } },
      { timeoutMs: 1000, beforeCall },
    );
    expect(marks).toEqual(["mark"]);
    expect(result?.mime).toBe("image/png");
    expect(pngSize(result?.bytes ?? new Uint8Array())).toEqual({
      width: 1600,
      height: 2000,
    });
    expect(result?.usage).toEqual({
      inputTextTokens: 250,
      inputImageTokens: 0,
      outputTokens: 1800,
    });
    expect(generate).not.toHaveBeenCalled();
    expect(storeAsset).not.toHaveBeenCalled();

    vi.resetModules();
    vi.stubEnv("KILN_MOCK_FAIL", "openai");
    const down = (await import("@/providers/openai/image")).openaiImageProvider;
    marks.length = 0;
    await expect(
      down.generateBytes?.(input, { timeoutMs: 1000, beforeCall }),
    ).rejects.toMatchObject({ status: 503 });
    expect(marks).toEqual([]);
    expect(generate).not.toHaveBeenCalled();
  });

  it("a live run without a key marks nothing and reports no usage", async () => {
    vi.stubEnv("KILN_PROVIDERS", "live");
    const { openaiImageProvider } = await import("@/providers/openai/image");
    expect(openaiImageProvider.generateBytes).toBeTypeOf("function");
    const marks: string[] = [];
    const result = await openaiImageProvider.generateBytes?.(input, {
      timeoutMs: 1000,
      beforeCall: async () => {
        marks.push("mark");
      },
    });
    expect(marks).toEqual([]);
    // The stand-in setting is drawn, but no call was made, so none counts.
    expect(result?.bytes?.length).toBeGreaterThan(0);
    expect(result?.mime).toBe("image/png");
    expect(result?.usage).toBeUndefined();
    expect(generate).not.toHaveBeenCalled();
  });
});
