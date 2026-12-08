import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real runtime is never loaded here: a case that reached it would throw.
const runtime = vi.hoisted(() => ({ loads: 0 }));
vi.mock("onnxruntime-node", () => {
  runtime.loads++;
  throw new Error("a test loaded the real runtime");
});

const { birefnetSegmenter, toInput, toMask } = await import(
  "@/server/cutout/birefnet"
);
const { pickSegmenter } = await import("@/server/cutout/pick");
const { CutoutFailure } = await import("@/server/cutout/segmenter");

const SIDE = 1024;
const AREA = SIDE * SIDE;

// A runtime that keeps what it was asked: the sessions made, and each run's
// inputs. Its session answers one logit map, as the model does.
function fakeRuntime(logit = 20) {
  const made: string[] = [];
  const runs: Record<string, FakeTensor>[] = [];
  class FakeTensor {
    constructor(
      readonly type: string,
      readonly data: Float32Array,
      readonly dims: readonly number[],
    ) {}
  }
  const session = {
    inputNames: ["input_image"],
    outputNames: ["output_image"],
    run: async (feeds: Record<string, FakeTensor>) => {
      runs.push(feeds);
      return {
        output_image: new FakeTensor(
          "float32",
          new Float32Array(AREA).fill(logit),
          [1, 1, SIDE, SIDE],
        ),
      };
    },
  };
  const ort = {
    Tensor: FakeTensor,
    InferenceSession: {
      create: async (path: string) => {
        made.push(path);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return session;
      },
    },
  };
  const load = vi.fn(async () => ort);
  return { load, made, runs };
}

// The test stands in for the package's types on purpose.
const segmenterOn = (load: unknown, modelPath = "/models/model.onnx") =>
  birefnetSegmenter({ modelPath, load } as unknown as Parameters<
    typeof birefnetSegmenter
  >[0]);

const picture = (r: number, g: number, b: number) => {
  const rgb = new Uint8Array(AREA * 3);
  for (let i = 0; i < AREA; i++) rgb.set([r, g, b], i * 3);
  return rgb;
};

describe("BiRefNet lite on this machine", () => {
  beforeEach(() => {
    runtime.loads = 0;
  });

  it("the model's input is 1 x 3 x 1024 x 1024 float32, channel by channel", async () => {
    const { load, runs } = fakeRuntime();
    const rgb = picture(0, 0, 0);
    // Three pixels that tell the channels and the rows apart.
    rgb.set([255, 0, 0], 0);
    rgb.set([0, 255, 0], 3);
    rgb.set([0, 0, 255], SIDE * 3);
    await segmenterOn(load).segment(rgb);

    expect(runs).toHaveLength(1);
    expect(Object.keys(runs[0])).toEqual(["input_image"]);
    const input = runs[0].input_image;
    expect(input.type).toBe("float32");
    expect([...input.dims]).toEqual([1, 3, SIDE, SIDE]);
    expect(input.data).toBeInstanceOf(Float32Array);
    expect(input.data).toHaveLength(3 * AREA);
    // All of red, then all of green, then all of blue.
    const lit = (channel: number, pixel: number) =>
      input.data[channel * AREA + pixel] > 0;
    expect([lit(0, 0), lit(1, 0), lit(2, 0)]).toEqual([true, false, false]);
    expect([lit(0, 1), lit(1, 1), lit(2, 1)]).toEqual([false, true, false]);
    expect([lit(0, SIDE), lit(1, SIDE), lit(2, SIDE)]).toEqual([
      false,
      false,
      true,
    ]);
    const direct = toInput(rgb);
    expect(
      Buffer.from(direct.buffer, direct.byteOffset, direct.byteLength).equals(
        Buffer.from(
          input.data.buffer,
          input.data.byteOffset,
          input.data.byteLength,
        ),
      ),
    ).toBe(true);
  });

  it("each channel is normalized with the pinned mean and std", () => {
    // preprocessor_config.json at the pinned revision: pixels scaled to 0–1,
    // then (x - mean) / std with the ImageNet numbers.
    const MEAN = [0.485, 0.456, 0.406];
    const STD = [0.229, 0.224, 0.225];
    const rgb = picture(255, 0, 128);
    rgb.set([0, 255, 51], 3);
    const input = toInput(rgb);
    expect(input).toBeInstanceOf(Float32Array);
    expect(input).toHaveLength(3 * AREA);
    const at = (channel: number, pixel: number) =>
      input[channel * AREA + pixel];
    expect(at(0, 0)).toBeCloseTo((1 - MEAN[0]) / STD[0], 4);
    expect(at(1, 0)).toBeCloseTo((0 - MEAN[1]) / STD[1], 4);
    expect(at(2, 0)).toBeCloseTo((128 / 255 - MEAN[2]) / STD[2], 4);
    expect(at(0, 1)).toBeCloseTo((0 - MEAN[0]) / STD[0], 4);
    expect(at(1, 1)).toBeCloseTo((1 - MEAN[1]) / STD[1], 4);
    expect(at(2, 1)).toBeCloseTo((0.2 - MEAN[2]) / STD[2], 4);
    // Known numbers, so a swapped mean and std cannot pass.
    expect(at(0, 0)).toBeCloseTo(2.2489, 3);
    expect(at(1, 0)).toBeCloseTo(-2.0357, 3);
    expect(at(2, AREA - 1)).toBeCloseTo(0.4265, 3);
  });

  it("the output goes through a sigmoid to 0–255: far below zero is 0, zero is 128, far above is 255", async () => {
    const mask = toMask(new Float32Array([-30, 0, 30, -1, 1, 2.5]));
    expect(mask).toBeInstanceOf(Uint8Array);
    expect([...mask]).toEqual([0, 128, 255, 69, 186, 236]);

    const { load } = fakeRuntime(0);
    const out = await segmenterOn(load).segment(picture(9, 9, 9));
    expect(out).toBeInstanceOf(Uint8Array);
    expect(out).toHaveLength(AREA);
    expect(new Set(out)).toEqual(new Set([128]));
  });

  it("it records itself as the pinned model", () => {
    expect(segmenterOn(fakeRuntime().load).id).toBe("birefnet-lite@de15b22");
  });

  it("two cut-outs use one session", async () => {
    const { load, made, runs } = fakeRuntime();
    const segmenter = segmenterOn(load, "/models/birefnet-lite-de15b22.onnx");
    // Nothing is loaded until the first cut-out asks.
    expect(load).not.toHaveBeenCalled();
    await segmenter.segment(picture(1, 2, 3));
    await segmenter.segment(picture(4, 5, 6));
    expect(load).toHaveBeenCalledOnce();
    expect(made).toEqual(["/models/birefnet-lite-de15b22.onnx"]);
    expect(runs).toHaveLength(2);
  });

  it("two cut-outs starting together make one session", async () => {
    const { load, made, runs } = fakeRuntime();
    const segmenter = segmenterOn(load);
    await Promise.all([
      segmenter.segment(picture(1, 2, 3)),
      segmenter.segment(picture(4, 5, 6)),
    ]);
    expect(load).toHaveBeenCalledOnce();
    expect(made).toHaveLength(1);
    expect(runs).toHaveLength(2);
  });

  it("a runtime that cannot load fails the cut-out as a machine that cannot run it", async () => {
    const load = vi.fn(async () => {
      throw new Error("Cannot find module '../bin/napi-v6/darwin/x64/binding'");
    });
    const failed = await segmenterOn(load)
      .segment(picture(1, 2, 3))
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failed).toBeInstanceOf(CutoutFailure);
    expect(failed).toMatchObject({ code: "runtime" });
  });

  it("a model file the runtime cannot open fails the same way", async () => {
    const load = vi.fn(async () => ({
      Tensor: class {},
      InferenceSession: {
        create: async () => {
          throw new Error("Load model failed: protobuf parsing failed");
        },
      },
    }));
    await expect(
      segmenterOn(load).segment(picture(1, 2, 3)),
    ).rejects.toMatchObject({ code: "runtime" });
  });

  it("the module loads the runtime when a cut-out first needs it, never when it is imported", () => {
    const source = readFileSync(
      join(process.cwd(), "src/server/cutout/birefnet.ts"),
      "utf8",
    );
    expect(source).toMatch(/await import\(\s*["']onnxruntime-node["']\s*\)/);
    expect(source).not.toMatch(
      /^import\s+(?!type\b)[^;]*["']onnxruntime-node["']/m,
    );
    expect(source).not.toMatch(/require\(\s*["']onnxruntime-node["']\s*\)/);
  });

  describe("picking the segmenter", () => {
    let dir = "";
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "kiln-pick-test-"));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    });

    it("the stand-in and off never load the runtime or the model file", async () => {
      const fetched = vi.fn(async () => {
        throw new Error("a test reached the network");
      });
      vi.stubGlobal("fetch", fetched);

      expect(await pickSegmenter("off", dir)).toBeNull();
      const standIn = await pickSegmenter("fake", dir);
      expect(standIn?.id).toBe("fake");
      const mask = await standIn?.segment(picture(7, 7, 7));
      expect(mask).toHaveLength(AREA);

      expect(fetched).not.toHaveBeenCalled();
      expect(runtime.loads).toBe(0);
      expect(readdirSync(dir)).toEqual([]);
    });
  });
});
