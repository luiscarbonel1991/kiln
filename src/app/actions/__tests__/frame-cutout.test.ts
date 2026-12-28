import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Asking for the photo's cut-out from a frame, at the action's own door and
// without a database: what it takes from the caller. What it queues is held
// against the database (cutout-queue.db.test.ts).
const queueCutout = vi.fn(async (..._args: unknown[]) => null);
const wake = vi.fn();
const refresh = vi.fn();

vi.mock("next/cache", () => ({ refresh }));
vi.mock("@/server/cutout-repository", async (original) => ({
  ...(await original<typeof import("@/server/cutout-repository")>()),
  queueCutout,
}));
vi.mock("@/server/cutout-worker", async (original) => ({
  ...(await original<typeof import("@/server/cutout-worker")>()),
  ensureCutoutWorker: () => ({ wake, stop: () => {}, idle: async () => {} }),
}));

const FRAME = {
  projectId: "project-1",
  destinationId: "etsy",
  slotKey: "hero",
};

describe("cutOutFrameAction", () => {
  let cutOutFrameAction: (
    input: unknown,
  ) => Promise<{ ok: true } | { error: string }>;
  // The server's modules take seconds to load the first time on a busy
  // machine: here, with a limit of its own, and not in the first case.
  beforeAll(async () => {
    ({ cutOutFrameAction } = await import("@/app/actions/frame-cutout"));
  }, 30_000);
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("it takes a project and a frame: a product, a photo or a segmenter from the caller is refused before anything is queued", async () => {
    for (const input of [
      { ...FRAME, productId: "product-of-another-studio" },
      { ...FRAME, photoUrl: "https://elsewhere.test/any.png" },
      { ...FRAME, segmenter: "fake" },
      { ...FRAME, destinationId: "etsy.hero" },
      { ...FRAME, slotKey: "" },
      { ...FRAME, projectId: "" },
      { projectId: "project-1" },
      "project-1",
      null,
    ]) {
      const outcome = await cutOutFrameAction(input).catch(() => ({
        error: "refused",
      }));
      expect(outcome, JSON.stringify(input)).toHaveProperty("error");
    }
    expect(queueCutout).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("neither it nor what it shares with the product's page can run a cut-out", () => {
    for (const path of [
      "src/app/actions/frame-cutout.ts",
      "src/server/ask-cutout.ts",
    ]) {
      const file = join(process.cwd(), path);
      expect(existsSync(file), path).toBe(true);
      expect(readFileSync(file, "utf8"), path).not.toMatch(
        /@\/server\/cutout\/(cut-out|pick|birefnet|fake|photo|segmenter|model-file)|createCutoutLoop|onnxruntime/,
      );
    }
  });
});
