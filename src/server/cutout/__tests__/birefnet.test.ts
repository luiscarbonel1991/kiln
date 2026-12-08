import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIDE as SEGMENTER_SIDE } from "@/server/cutout/segmenter";

// The real runtime is never loaded here: a case that reached it would throw.
const runtime = vi.hoisted(() => ({ loads: 0 }));
vi.mock("onnxruntime-node", () => {
  runtime.loads++;
  throw new Error("a test loaded the real runtime");
});

// The module the cut-out process loads: one session, one run, and plain
// errors with a code (it may import nothing of Kiln's).
const birefnet = (await import("@/server/cutout/birefnet")) as unknown as {
  SIDE: number;
  toInput(rgb: Uint8Array): Float32Array;
  toMask(logits: ArrayLike<number>): Uint8Array;
  loadRuntime(): Promise<unknown>;
  segmentOnce(
    modelPath: string,
    rgb: Uint8Array,
    load?: () => Promise<unknown>,
  ): Promise<Uint8Array>;
};
const { toInput, toMask } = birefnet;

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

// One cut-out, on a runtime of the test's.
const segmentOn = (
  load: () => Promise<unknown>,
  rgb: Uint8Array,
  modelPath = "/models/model.onnx",
) => birefnet.segmentOnce(modelPath, rgb, load);

const failureOf = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: unknown) => error,
  );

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
    await segmentOn(load, rgb);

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
    const out = await segmentOn(load, picture(9, 9, 9));
    expect(out).toBeInstanceOf(Uint8Array);
    expect(out).toHaveLength(AREA);
    expect(new Set(out)).toEqual(new Set([128]));
  });

  it("one cut-out makes one session and runs it once", async () => {
    const { load, made, runs } = fakeRuntime();
    const mask = await segmentOn(
      load,
      picture(1, 2, 3),
      "/models/birefnet-lite-de15b22.onnx",
    );
    expect(mask).toHaveLength(AREA);
    expect(load).toHaveBeenCalledOnce();
    expect(made).toEqual(["/models/birefnet-lite-de15b22.onnx"]);
    expect(runs).toHaveLength(1);
  });

  it("nothing is kept between cut-outs: the next one loads and opens the model again", async () => {
    const { load, made, runs } = fakeRuntime();
    await segmentOn(load, picture(1, 2, 3));
    await segmentOn(load, picture(4, 5, 6));
    // A cut-out process serves one cut-out; no session waits for a second.
    expect(load).toHaveBeenCalledTimes(2);
    expect(made).toHaveLength(2);
    expect(runs).toHaveLength(2);
  });

  it("a runtime that cannot load is reported as a machine that cannot run it", async () => {
    const load = vi.fn(async () => {
      throw new Error("Cannot find module '../bin/napi-v6/darwin/x64/binding'");
    });
    const failed = await failureOf(segmentOn(load, picture(1, 2, 3)));
    expect(failed).toBeInstanceOf(Error);
    expect(failed).toMatchObject({ code: "runtime" });
  });

  it("a model file the runtime cannot open is reported the same way", async () => {
    const load = vi.fn(async () => ({
      Tensor: class {},
      InferenceSession: {
        create: async () => {
          throw new Error("Load model failed: protobuf parsing failed");
        },
      },
    }));
    expect(await failureOf(segmentOn(load, picture(1, 2, 3)))).toMatchObject({
      code: "runtime",
    });
  });

  it("an allocation failure is reported as out of memory", async () => {
    for (const said of [
      "Failed to allocate memory for requested buffer of size 4294967296",
      "std::bad_alloc",
    ]) {
      // While the session is made, and while it runs.
      const opening = vi.fn(async () => ({
        Tensor: class {},
        InferenceSession: {
          create: async () => {
            throw new Error(said);
          },
        },
      }));
      expect(
        await failureOf(segmentOn(opening, picture(1, 2, 3))),
      ).toMatchObject({ code: "memory" });

      const running = vi.fn(async () => ({
        Tensor: class {
          constructor(
            readonly type: string,
            readonly data: Float32Array,
            readonly dims: readonly number[],
          ) {}
        },
        InferenceSession: {
          create: async () => ({
            inputNames: ["input_image"],
            outputNames: ["output_image"],
            run: async () => {
              throw new Error(said);
            },
          }),
        },
      }));
      expect(
        await failureOf(segmentOn(running, picture(1, 2, 3))),
      ).toMatchObject({ code: "memory" });
    }
  });

  it("an answer that is not a mask is neither of the two: it is passed on without a reason of its own", async () => {
    const load = vi.fn(async () => ({
      Tensor: class {
        constructor(
          readonly type: string,
          readonly data: Float32Array,
          readonly dims: readonly number[],
        ) {}
      },
      InferenceSession: {
        create: async () => ({
          inputNames: ["input_image"],
          outputNames: ["output_image"],
          run: async () => ({ output_image: { data: new Float32Array(10) } }),
        }),
      },
    }));
    const failed = await failureOf(segmentOn(load, picture(1, 2, 3)));
    expect(failed).toBeInstanceOf(Error);
    expect((failed as { code?: unknown }).code).not.toBe("runtime");
    expect((failed as { code?: unknown }).code).not.toBe("memory");
  });

  it("its side is the segmenter's", () => {
    expect(birefnet.SIDE).toBe(SEGMENTER_SIDE);
    expect(birefnet.SIDE).toBe(SIDE);
  });

  it("the runtime's own loader is there for the check, and nothing calls it on import", () => {
    expect(typeof birefnet.loadRuntime).toBe("function");
    expect(runtime.loads).toBe(0);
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

  it("the module imports nothing of Kiln's, so the cut-out process can load it unbuilt", () => {
    const source = readFileSync(
      join(process.cwd(), "src/server/cutout/birefnet.ts"),
      "utf8",
    );
    const imported = [
      ...source.matchAll(/\bfrom\s+["']([^"']+)["']/g),
      ...source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g),
      ...source.matchAll(/^\s*import\s+["']([^"']+)["']/gm),
    ].map((match) => match[1]);
    expect(
      imported.filter(
        (name) => !name.startsWith("node:") && name !== "onnxruntime-node",
      ),
    ).toEqual([]);
  });
});
