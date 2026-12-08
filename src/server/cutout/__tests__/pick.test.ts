import { describe, expect, it, vi } from "vitest";

// The real runtime is never loaded here: a case that reached it would throw.
vi.mock("onnxruntime-node", () => {
  throw new Error("a test loaded the real runtime");
});

const { pickSegmenter } = await import("@/server/cutout/pick");
const { CutoutFailure } = await import("@/server/cutout/segmenter");

// The model file's module rejects with a plain error that carries a code (it
// may import nothing of Kiln's). Where the segmenter is picked, that becomes
// the failure a row keeps, so it reads as its own reason and not as
// "something went wrong".
const coded = (code: string) =>
  Object.assign(new Error(`the model file: ${code}`), { code });

describe("picking the local segmenter", () => {
  it("a model that could not be fetched, or was not the expected file, fails the cut-out with that reason", async () => {
    for (const code of ["model-unreachable", "model-mismatch"] as const) {
      const load = vi.fn();
      const failed = await pickSegmenter("local", "/models", {
        ensureModel: async () => {
          throw coded(code);
        },
        load,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(CutoutFailure);
      expect(failed).toMatchObject({ code });
      expect(load).not.toHaveBeenCalled();
    }
  });

  it("any other error of the model file is passed on as it is", async () => {
    const full = coded("ENOSPC");
    await expect(
      pickSegmenter("local", "/models", {
        ensureModel: async () => {
          throw full;
        },
      }),
    ).rejects.toBe(full);
  });

  it("the model file is checked on every pick, and its segmenter is made once", async () => {
    const ensureModel = vi.fn(async (dir: string) => `${dir}/model.onnx`);
    const load = vi.fn();
    const first = await pickSegmenter("local", "/one", { ensureModel, load });
    const second = await pickSegmenter("local", "/one", { ensureModel, load });
    expect(first?.id).toBe("birefnet-lite@de15b22");
    expect(second).toBe(first);
    expect(ensureModel.mock.calls).toEqual([["/one"], ["/one"]]);
    // Picking loads nothing: the runtime waits for the first cut-out.
    expect(load).not.toHaveBeenCalled();
  });
});
