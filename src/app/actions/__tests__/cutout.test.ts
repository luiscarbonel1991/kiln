import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CutoutView } from "@/lib/cutout-words";

// Asking for a cut-out, without a database: the repository, the loop and the
// view are records of calls, and every segmenter is watched. The action only
// queues and wakes; the photo is cut out by the loop, later.
const world = vi.hoisted(() => ({
  mode: "fake" as "local" | "fake" | "off",
  order: [] as string[],
}));
const SEGMENTER = { fake: "fake", local: "birefnet-lite@de15b22" } as const;

const VIEW: CutoutView = {
  photoUrl: "https://storage.test/products/front.png",
  state: "queued",
  maskUrl: null,
  segmenter: "fake",
  reason: null,
  modelReady: true,
};

type Queued = { id: string; status: string } | { refused: "no-photo" } | null;
const queueCutout = vi.fn(
  async (
    _maker: { id: string },
    _productId: string,
    _segmenter: string,
  ): Promise<Queued> => {
    world.order.push("queued");
    return { id: "cutout-1", status: "queued" };
  },
);
const productCutout = vi.fn(
  async (
    _maker: { id: string },
    _productId: string,
  ): Promise<CutoutView | null> => {
    world.order.push("viewed");
    return VIEW;
  },
);
const wake = vi.fn(() => {
  world.order.push("woken");
});
const segmented = vi.fn(async () => new Uint8Array(1024 * 1024));
const cutOutPhoto = vi.fn(async () => ({
  png: new Uint8Array(),
  width: 1,
  height: 1,
}));
const pickSegmenter = vi.fn(async () => null);

// Who is signed in: a stand-in studio's owner, with or without a database.
vi.mock("@/server/session", () => ({
  requireMaker: async () => ({
    id: "test",
    slug: "test",
    name: "Test",
    member: { id: "m1", userId: "u1", role: "owner" },
  }),
  denyWithoutSession: async () => null,
}));

vi.mock("@/server/product-repository", () => ({
  getProduct: async () => null,
  updateProduct: async () => null,
  productProjects: async () => [],
  deleteProduct: async () => ({ deleted: true }),
  upsertProducts: async () => [],
  importCatalog: async () => [],
  listProducts: async () => [],
}));
vi.mock("@/server/cutout/mode", async (original) => ({
  ...(await original<typeof import("@/server/cutout/mode")>()),
  cutoutMode: () => world.mode,
  currentSegmenterId: () =>
    world.mode === "off" ? null : SEGMENTER[world.mode],
}));
vi.mock("@/server/cutout-repository", async (original) => ({
  ...(await original<typeof import("@/server/cutout-repository")>()),
  queueCutout,
}));
vi.mock("@/server/cutout-view", async (original) => ({
  ...(await original<typeof import("@/server/cutout-view")>()),
  productCutout,
}));
vi.mock("@/server/cutout-worker", async (original) => ({
  ...(await original<typeof import("@/server/cutout-worker")>()),
  ensureCutoutWorker: () => ({
    wake,
    stop: () => {},
    idle: async () => {},
  }),
}));
vi.mock("@/server/cutout/cut-out", async (original) => ({
  ...(await original<typeof import("@/server/cutout/cut-out")>()),
  cutOutPhoto,
}));
vi.mock("@/server/cutout/pick", async (original) => ({
  ...(await original<typeof import("@/server/cutout/pick")>()),
  pickSegmenter,
}));
vi.mock("@/server/cutout/fake", async (original) => ({
  ...(await original<typeof import("@/server/cutout/fake")>()),
  fakeSegmenter: { id: "fake", segment: segmented },
}));

const { cutOutPhotoAction } = await import("@/app/actions/products");

beforeEach(() => {
  vi.clearAllMocks();
  world.mode = "fake";
  world.order = [];
});

const notCutOut = () => {
  expect(segmented).not.toHaveBeenCalled();
  expect(cutOutPhoto).not.toHaveBeenCalled();
  expect(pickSegmenter).not.toHaveBeenCalled();
};

describe("cutOutPhotoAction", () => {
  it("the action queues, wakes the loop and returns before any segmenter is called", async () => {
    const result = await cutOutPhotoAction("row-1");

    expect(result).toEqual(VIEW);
    expect(world.order).toEqual(["queued", "woken", "viewed"]);
    expect(wake).toHaveBeenCalledOnce();
    notCutOut();

    // The file it lives in cannot run a cut-out: it imports no segmenter and
    // none of the steps that make a mask.
    const source = readFileSync(
      join(process.cwd(), "src/app/actions/products.ts"),
      "utf8",
    );
    expect(source).not.toMatch(
      /@\/server\/cutout\/(cut-out|pick|birefnet|fake|photo|segmenter|model-file)/,
    );
    expect(source).not.toMatch(/createCutoutLoop|onnxruntime/);
  });

  it("it takes the product's id and nothing else from the caller", async () => {
    await cutOutPhotoAction("row-1");
    expect(queueCutout.mock.calls).toEqual([
      [expect.objectContaining({ id: "test" }), "row-1", "fake"],
    ]);
    expect(productCutout.mock.calls).toEqual([
      [expect.objectContaining({ id: "test" }), "row-1"],
    ]);

    // The segmenter is the one this Kiln runs, never one the caller names.
    world.mode = "local";
    await cutOutPhotoAction("row-2");
    expect(queueCutout.mock.calls[1].slice(1)).toEqual([
      "row-2",
      "birefnet-lite@de15b22",
    ]);

    // Anything that is not an id is refused before it reaches the queue.
    const calls = queueCutout.mock.calls.length;
    for (const input of [
      { id: "row-1", photoUrl: "https://elsewhere.test/any.png" },
      ["row-1", "https://elsewhere.test/any.png"],
      "",
      null,
      42,
    ]) {
      const answered: unknown = await cutOutPhotoAction(input).catch(() => ({
        error: "refused",
      }));
      expect(answered).toHaveProperty("error");
    }
    expect(queueCutout).toHaveBeenCalledTimes(calls);
    expect(JSON.stringify(queueCutout.mock.calls)).not.toContain("elsewhere");
    expect(wake).toHaveBeenCalledTimes(calls);
  });

  it("a product with no photo: This product has no photo to cut out.", async () => {
    queueCutout.mockResolvedValueOnce({ refused: "no-photo" });
    expect(await cutOutPhotoAction("row-typed")).toEqual({
      error: "This product has no photo to cut out.",
    });
    notCutOut();
  });

  it("an unknown product answers as one that no longer exists", async () => {
    queueCutout.mockResolvedValueOnce(null);
    expect(await cutOutPhotoAction("row-of-another-studio")).toEqual({
      error: "That product no longer exists.",
    });
    notCutOut();
  });

  it("a second click gets the cut-out already on its way, not a refusal", async () => {
    queueCutout.mockResolvedValueOnce({ id: "cutout-1", status: "running" });
    productCutout.mockResolvedValueOnce({ ...VIEW, state: "running" });
    expect(await cutOutPhotoAction("row-1")).toEqual({
      ...VIEW,
      state: "running",
    });
  });

  it("with cut-outs off it queues nothing and says so", async () => {
    world.mode = "off";
    expect(await cutOutPhotoAction("row-1")).toEqual({
      error:
        "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.",
    });
    expect(queueCutout).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
    notCutOut();
  });
});
