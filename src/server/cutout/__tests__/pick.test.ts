import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CutoutReason } from "@/lib/cutout-reasons";
import type {
  CutoutRunner,
  StoppableSegmenter,
} from "@/server/cutout/__tests__/stand-ins/harness";

// The real runtime is never loaded here: a case that reached it would throw.
const runtime = vi.hoisted(() => ({ loads: 0 }));
vi.mock("onnxruntime-node", () => {
  runtime.loads++;
  throw new Error("a test loaded the real runtime");
});

const { pickSegmenter } = await import("@/server/cutout/pick");
const { CutoutFailure } = await import("@/server/cutout/segmenter");

// The local segmenter is picked with the runner that starts the cut-out
// process: the model runs there, never in the process that picks.
const pick = pickSegmenter as unknown as (
  mode: "local" | "fake" | "off",
  dir: string,
  deps?: {
    ensureModel?: (dir: string) => Promise<string>;
    runner?: CutoutRunner;
  },
) => Promise<StoppableSegmenter | null>;

const AREA = 1024 * 1024;

// A runner that keeps what it was asked and answers a mask of its own.
function fakeRunner(grey = 77) {
  const run = vi.fn(
    async (_request: {
      modelPath: string;
      rgb: Uint8Array;
      signal?: AbortSignal;
    }) => ({
      mask: new Uint8Array(AREA).fill(grey),
      peakRssKb: 8_388_608,
      seconds: 9.1,
    }),
  );
  const runner: CutoutRunner = {
    run,
    alive: () => false,
    killAll: () => {},
  };
  return { runner, run };
}

// The model file's module rejects with a plain error that carries a code (it
// may import nothing of Kiln's). Where the segmenter is picked, that becomes
// the failure a row keeps, so it reads as its own reason and not as
// "something went wrong".
const coded = (code: string) =>
  Object.assign(new Error(`the model file: ${code}`), { code });

describe("picking the local segmenter", () => {
  beforeEach(() => {
    runtime.loads = 0;
  });

  it("a model that could not be fetched, or was not the expected file, fails the cut-out with that reason, and no process is started", async () => {
    for (const code of ["model-unreachable", "model-mismatch"] as const) {
      const { runner, run } = fakeRunner();
      const failed = await pick("local", "/models", {
        ensureModel: async () => {
          throw coded(code);
        },
        runner,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(CutoutFailure);
      expect(failed).toMatchObject({ code });
      expect(run).not.toHaveBeenCalled();
    }
  });

  it("any other error of the model file is passed on as it is", async () => {
    const full = coded("ENOSPC");
    await expect(
      pick("local", "/models", {
        ensureModel: async () => {
          throw full;
        },
        runner: fakeRunner().runner,
      }),
    ).rejects.toBe(full);
  });

  it("the model file is checked on every pick, and picking starts no process", async () => {
    const ensureModel = vi.fn(async (dir: string) => `${dir}/model.onnx`);
    const { runner, run } = fakeRunner();
    const first = await pick("local", "/one", { ensureModel, runner });
    await pick("local", "/one", { ensureModel, runner });
    expect(first?.id).toBe("birefnet-lite@de15b22");
    expect(ensureModel.mock.calls).toEqual([["/one"], ["/one"]]);
    // Picking loads nothing and starts nothing: that waits for a cut-out.
    expect(run).not.toHaveBeenCalled();
    expect(runtime.loads).toBe(0);
  });

  it("a cut-out on the local segmenter hands the runner the model's path and the photo's bytes, and answers the runner's mask", async () => {
    const { runner, run } = fakeRunner(77);
    const segmenter = await pick("local", "/two", {
      ensureModel: async (dir) => `${dir}/model.onnx`,
      runner,
    });
    const rgb = new Uint8Array(AREA * 3).fill(9);
    // The loop's way to tell it to stop goes with it.
    const limit = new AbortController();
    const mask = await segmenter?.segment(rgb, { signal: limit.signal });

    expect(run).toHaveBeenCalledOnce();
    const [request] = run.mock.calls[0];
    expect(Object.keys(request).sort()).toEqual(["modelPath", "rgb", "signal"]);
    expect(request.modelPath).toBe("/two/model.onnx");
    expect(request.rgb).toHaveLength(AREA * 3);
    expect(request.rgb[0]).toBe(9);
    expect(request.signal).toBe(limit.signal);
    expect(mask).toHaveLength(AREA);
    expect(new Set(mask)).toEqual(new Set([77]));
    // The model ran in the runner's process: this one loaded no runtime.
    expect(runtime.loads).toBe(0);
  });

  it("what the runner reports is the cut-out's failure, as it is", async () => {
    for (const code of ["memory", "crashed", "runtime"]) {
      const { runner, run } = fakeRunner();
      // The codes of a dead process are the amendment's own.
      const died = new CutoutFailure(code as CutoutReason);
      run.mockRejectedValueOnce(died);
      const segmenter = await pick("local", `/three-${code}`, {
        ensureModel: async (dir) => `${dir}/model.onnx`,
        runner,
      });
      await expect(segmenter?.segment(new Uint8Array(AREA * 3))).rejects.toBe(
        died,
      );
    }
  });

  it("no segmenter is kept between picks: each cut-out's process starts from nothing", async () => {
    const [one, other] = [fakeRunner(11), fakeRunner(22)];
    const ensureModel = async (dir: string) => `${dir}/model.onnx`;
    const first = await pick("local", "/same", {
      ensureModel,
      runner: one.runner,
    });
    const second = await pick("local", "/same", {
      ensureModel,
      runner: other.runner,
    });
    expect(new Set(await second?.segment(new Uint8Array(AREA * 3)))).toEqual(
      new Set([22]),
    );
    expect(new Set(await first?.segment(new Uint8Array(AREA * 3)))).toEqual(
      new Set([11]),
    );
    expect(one.run).toHaveBeenCalledOnce();
    expect(other.run).toHaveBeenCalledOnce();
  });

  it("the stand-in and off never start a cut-out process", async () => {
    const { runner, run } = fakeRunner();
    const ensureModel = vi.fn(async (dir: string) => `${dir}/model.onnx`);
    expect(await pick("off", "/four", { ensureModel, runner })).toBeNull();
    const standIn = await pick("fake", "/four", { ensureModel, runner });
    expect(standIn?.id).toBe("fake");
    expect(await standIn?.segment(new Uint8Array(AREA * 3))).toHaveLength(AREA);
    expect(run).not.toHaveBeenCalled();
    expect(ensureModel).not.toHaveBeenCalled();
    expect(runtime.loads).toBe(0);
  });

  it("the module that picks imports neither the BiRefNet module nor the runtime", () => {
    const source = readFileSync(
      join(process.cwd(), "src/server/cutout/pick.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/birefnet["']/);
    expect(source).not.toContain("onnxruntime-node");
  });
});
