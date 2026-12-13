import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Kiln's real @google/genai client (getGenAI) against a stubbed fetch: the
// requests Kiln's paid Gemini calls make, counted, without the network. The
// other Google tests mock the client, so they cannot see what the SDK adds or
// refuses.
vi.mock("@/providers/keys", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  providerKey: () => "test-key",
}));
vi.mock("@/providers/google/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasGoogleKey: () => true,
}));
vi.mock("@/providers/asset-bytes", () => ({
  fetchAsset: async () => ({
    bytes: Buffer.from("png"),
    base64: "cG5n",
    mime: "image/png",
  }),
  storeAsset: async () => "https://store/x",
}));
vi.mock("@/providers/frame", () => ({
  isFetchable: () => true,
  frameSizedTo: async () => Buffer.from("framed"),
  startFrameStandIn: async () => ({ bytes: new Uint8Array(), mime: "" }),
}));

const { googleImageProvider } = await import("@/providers/google/image");
const { googleVisionProvider } = await import("@/providers/google/vision");
const { googleVideoProvider } = await import("@/providers/google/video");

const sent: Request[] = [];
let answer: (req: Request) => Response;

beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      sent.push(req.clone());
      return answer(req);
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

// A first answer that stops at the decode limit and offers to go on, then a
// finished one: the SDK sends the second request unless the call says not to.
const continuable = (part: Record<string, unknown>) => () =>
  json({
    candidates: [
      {
        content: { role: "model", parts: [part] },
        ...(sent.length === 1
          ? { finishReason: "CONTINUATION", continuationToken: "next" }
          : { finishReason: "STOP" }),
      },
    ],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
  });

describe("the real Gemini SDK, one request per paid call", () => {
  it("an image call stops at the first answer, even one Gemini offers to continue", async () => {
    answer = continuable({
      inlineData: { mimeType: "image/png", data: "aW1hZ2U=" },
    });
    const result = await googleImageProvider.editBytes?.(
      {
        masterAssetUrl: "https://stub.local/plate.png",
        prompt: "a scene",
        imageInputs: [],
        negative: "",
        model: {
          provider: "google",
          model: "gemini-3.1-flash-image",
          aspect: "4:5",
          guidance: 7.5,
          strength: 0.65,
        },
      },
      { timeoutMs: 180_000 },
    );
    expect(Buffer.from(result?.bytes ?? []).toString()).toBe("image");
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain(":generateContent");
    expect(sent[0].url).toContain("/v1beta/models/");
  });

  it("a text call likewise", async () => {
    answer = continuable({
      text: JSON.stringify({
        name: "Slate",
        whatItIs: "a coaster",
        material: "slate",
        treatment: "engraved",
        colours: [],
        wording: [],
        useContext: "on a table",
      }),
    });
    await googleVisionProvider.draftProduct(
      { assetUrl: "https://store/slate.png" },
      { model: "gemini-3.8-flash" },
    );
    expect(sent).toHaveLength(1);
  });

  it("the video create is one request the SDK accepts, and a refusal is not retried", async () => {
    answer = (req) =>
      req.method === "DELETE"
        ? json({})
        : json({
            id: "i-1",
            status: "completed",
            output_video: { type: "video", data: "bXA0" },
          });
    const clip = await googleVideoProvider.animateBytes?.({
      startFrameAssetId: "https://store/scene.png",
      prompt: "Product video.",
      motion: "a slow push-in",
      durationSec: 5,
      model: {
        provider: "google",
        model: "gemini-omni-1.2-flash",
        aspect: "9:16",
        resolution: "720p",
      },
    });
    expect(Buffer.from(clip?.bytes ?? []).toString()).toBe("mp4");
    const creates = sent.filter((r) => r.method === "POST");
    expect(creates).toHaveLength(1);
    // Omni is served only on v1beta; v1 answers 404 for the model.
    expect(creates[0].url).toContain("/v1beta/interactions");
    for (const req of sent) expect(req.url).toContain("/v1beta/");
    expect(await creates[0].json()).toMatchObject({ background: true });

    sent.length = 0;
    answer = () => json({ error: { code: 503, message: "busy" } }, 503);
    await expect(
      googleVideoProvider.animateBytes?.({
        startFrameAssetId: "https://store/scene.png",
        prompt: "Product video.",
        motion: "a slow push-in",
        durationSec: 5,
        model: {
          provider: "google",
          model: "gemini-omni-1.2-flash",
          aspect: "9:16",
          resolution: "720p",
        },
      }),
    ).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });

  it("the Omni 1.2 create the SDK sends carries the resolution and the length asked", async () => {
    answer = (req) =>
      req.method === "DELETE"
        ? json({})
        : json({
            id: "i-2",
            status: "completed",
            model: "gemini-omni-1.2-flash",
            output_video: { type: "video", data: "bXA0" },
          });
    await googleVideoProvider.animateBytes?.({
      startFrameAssetId: "https://store/scene.png",
      prompt: "Product video.",
      motion: "a slow push-in",
      durationSec: 15,
      model: {
        provider: "google",
        model: "gemini-omni-1.2-flash",
        aspect: "16:9",
        resolution: "1080p",
      },
    });
    const creates = sent.filter((r) => r.method === "POST");
    expect(creates).toHaveLength(1);
    expect(await creates[0].json()).toMatchObject({
      model: "gemini-omni-1.2-flash",
      response_format: {
        type: "video",
        aspect_ratio: "16:9",
        resolution: "1080p",
        duration: "15s",
      },
    });
  });
});

// Nano Banana 3 may answer a reference with an alpha channel with a
// transparent scene (Google's default background is AUTO); Kiln asks it for an
// opaque one. Only Nano Banana 3 takes the field: Google refuses it elsewhere.
describe("the real Gemini SDK, the background a scene is asked for", () => {
  const scene = (model: string, aspect: string, size?: "1k" | "2k") =>
    googleImageProvider.editBytes?.(
      {
        masterAssetUrl: "https://stub.local/plate.png",
        prompt: "a scene",
        imageInputs: [],
        negative: "",
        model: {
          provider: "google",
          model,
          aspect,
          ...(size ? { size } : {}),
          guidance: 7.5,
          strength: 0.65,
        },
      },
      { timeoutMs: 180_000 },
    );
  const body = async (i = 0) =>
    (await sent[i].clone().json()) as {
      generationConfig?: { imageConfig?: Record<string, unknown> };
    };

  beforeEach(() => {
    answer = () =>
      json({
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ inlineData: { mimeType: "image/jpeg", data: "aW1n" } }],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
      });
  });

  it("a Nano Banana 3 scene asks Google for an opaque background on the wire", async () => {
    await scene("gemini-nano-banana-3", "4:5");
    expect(sent).toHaveLength(1);
    // v1 refuses imageConfig.background as an unknown field.
    expect(sent[0].url).toContain(
      "/v1beta/models/gemini-nano-banana-3:generateContent",
    );
    expect((await body()).generationConfig?.imageConfig).toEqual({
      aspectRatio: "3:4",
      background: "OPAQUE",
    });
  });

  it("the background rides beside the 2K size and the aspect, in one request", async () => {
    await scene("gemini-nano-banana-3", "4:5", "2k");
    expect(sent).toHaveLength(1);
    expect((await body()).generationConfig?.imageConfig).toEqual({
      aspectRatio: "3:4",
      imageSize: "2K",
      background: "OPAQUE",
    });
  });

  it("no other Gemini image model is sent a background (Google refuses it)", async () => {
    await scene("gemini-nano-banana-2.1", "4:5");
    await scene("gemini-nano-banana-2.1", "4:5", "2k");
    expect(sent).toHaveLength(2);
    expect((await body(0)).generationConfig?.imageConfig).toEqual({
      aspectRatio: "3:4",
    });
    expect((await body(1)).generationConfig?.imageConfig).toEqual({
      aspectRatio: "3:4",
      imageSize: "2K",
    });
    for (const req of sent) {
      expect(await req.clone().text()).not.toContain("background");
    }
  });
});

describe("the real Gemini SDK, a setting from text alone", () => {
  beforeEach(() => {
    answer = () =>
      json({
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ inlineData: { mimeType: "image/png", data: "aW1n" } }],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
      });
  });

  it("a text-to-image setting goes to v1beta as one request, with the 2K size, the aspect, and Nano Banana 3's opaque background on the wire", async () => {
    const result = await googleImageProvider.generateBytes?.(
      {
        prompt: "a real photograph of a place",
        negative: "text, logos",
        model: {
          provider: "google",
          model: "gemini-nano-banana-3",
          aspect: "4:5",
          size: "2k",
          guidance: 7.5,
          strength: 0.65,
        },
        marker: { w: 5, h: 3 },
      },
      { timeoutMs: 180_000 },
    );
    expect(Buffer.from(result?.bytes ?? []).toString()).toBe("img");
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain(
      "/v1beta/models/gemini-nano-banana-3:generateContent",
    );
    const body = (await sent[0].clone().json()) as {
      contents: { parts: Record<string, unknown>[] }[];
      generationConfig?: { imageConfig?: Record<string, unknown> };
    };
    expect(body.generationConfig?.imageConfig).toEqual({
      aspectRatio: "3:4",
      imageSize: "2K",
      background: "OPAQUE",
    });
    // Text alone: no image goes with it.
    const parts = body.contents.flatMap((c) => c.parts);
    expect(parts.some((p) => "inlineData" in p)).toBe(false);
    expect(JSON.stringify(parts)).toContain("a real photograph of a place");
    expect(JSON.stringify(parts)).toContain("Avoid: text, logos");
  });
});
