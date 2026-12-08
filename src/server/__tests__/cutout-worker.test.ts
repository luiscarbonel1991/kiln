import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Segmenter } from "@/server/cutout/segmenter";
import type { ClaimedCutout } from "@/server/cutout-repository";
import type { CutoutLoopDeps } from "@/server/cutout-worker";

// The loop that cuts photos out, on fakes: no database, no storage, no
// ImageMagick and no model. ensureCutoutWorker's own cases (at the end) run
// the real loop over a repository that is a record of calls.
const world = vi.hoisted(() => ({
  database: true,
  mode: "fake" as "local" | "fake" | "off",
}));
const repository = vi.hoisted(() => ({
  claimCutouts: vi.fn(async (): Promise<never[]> => []),
  renewCutoutLease: vi.fn(async () => true),
  completeCutout: vi.fn(async () => true),
  failCutout: vi.fn(async () => true),
  requeueExpiredCutouts: vi.fn(async () => 0),
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  hasDatabase: () => world.database,
}));
vi.mock("@/server/cutout/mode", async (original) => ({
  ...(await original<typeof import("@/server/cutout/mode")>()),
  cutoutMode: () => world.mode,
  currentSegmenterId: () =>
    world.mode === "off"
      ? null
      : world.mode === "fake"
        ? "fake"
        : "birefnet-lite@de15b22",
}));
vi.mock("@/server/cutout-repository", async (original) => ({
  ...(await original<typeof import("@/server/cutout-repository")>()),
  ...repository,
}));

const { createCutoutLoop } = await import("@/server/cutout-worker");
const { CutoutFailure } = await import("@/server/cutout/segmenter");

const SEGMENTER = "test-loop";
const PNG: Uint8Array = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);

const claimed = (id: string): ClaimedCutout => ({
  id,
  leaseToken: `t-${id}`,
  attempt: 1,
  makerId: `maker-of-${id}`,
  productId: `product-${id}`,
  photoUrl: `https://storage.test/products/${id}.png`,
});

const standIn: Segmenter = {
  id: SEGMENTER,
  segment: async () => new Uint8Array(1024 * 1024),
};

// A promise the test settles when it likes.
function held<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

// Fresh fakes for every loop, so no case reads another's calls.
function deps(queue: ClaimedCutout[], overrides: Partial<CutoutLoopDeps> = {}) {
  const fakes = {
    segmenter: SEGMENTER,
    leaseSec: 120,
    renewMs: 30_000,
    sweepMs: 20_000,
    timeoutMs: 120_000,
    claimCutouts: vi.fn(
      async (_segmenter: string, limit: number, _leaseSec: number) =>
        queue.splice(0, limit),
    ),
    renewCutoutLease: vi.fn(
      async (_id: string, _token: string, _leaseSec: number) => true,
    ),
    completeCutout: vi.fn(
      async (_id: string, _token: string, _maskUrl: string) => true,
    ),
    failCutout: vi.fn(
      async (_id: string, _token: string, _code: string) => true,
    ),
    requeueExpiredCutouts: vi.fn(async (_segmenter: string) => 0),
    fetchAsset: vi.fn(async (url: string) => ({
      bytes: Buffer.from(`photo at ${url}`),
      base64: "",
      mime: "image/png",
    })),
    storeAsset: vi.fn(
      async (_bytes: Uint8Array, _mime: string, prefix: string) =>
        `https://storage.test/${prefix}/mask.png`,
    ),
    pickSegmenter: vi.fn(async () => standIn),
    cutOutPhoto: vi.fn(async (_bytes: Uint8Array, _segmenter: Segmenter) => ({
      png: PNG,
      width: 300,
      height: 200,
    })),
    log: vi.fn((_message: string, _error?: unknown) => {}),
  } satisfies CutoutLoopDeps;
  // An override is a fake too, so its calls read the same way.
  return { ...fakes, ...overrides } as typeof fakes;
}

let loops: { stop(): void }[] = [];
const start = (d: CutoutLoopDeps) => {
  const loop = createCutoutLoop(d);
  loops.push(loop);
  return loop;
};

afterEach(() => {
  for (const loop of loops) loop.stop();
  loops = [];
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);

describe("the cut-out loop", () => {
  it("it runs one cut-out at a time, whatever is queued", async () => {
    const queue = ["a", "b", "c", "d"].map(claimed);
    let running = 0;
    let peak = 0;
    const d = deps(queue, {
      cutOutPhoto: vi.fn(async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return { png: PNG, width: 300, height: 200 };
      }),
    });
    const loop = start(d);
    loop.wake();
    loop.wake();
    await loop.idle();

    expect(peak).toBe(1);
    expect(d.completeCutout.mock.calls.map((call) => call[0])).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    // It never asks for more than the one it can run.
    for (const [segmenter, limit, leaseSec] of d.claimCutouts.mock.calls) {
      expect([segmenter, limit, leaseSec]).toEqual([SEGMENTER, 1, 120]);
    }
  });

  it("it reads the photo's address from the claimed row and stores the mask as an image/png under masks", async () => {
    const row = claimed("a");
    const d = deps([row]);
    const loop = start(d);
    loop.wake();
    await loop.idle();

    expect(d.fetchAsset.mock.calls).toEqual([[row.photoUrl]]);
    expect(d.cutOutPhoto).toHaveBeenCalledOnce();
    expect(Buffer.from(d.cutOutPhoto.mock.calls[0][0]).toString()).toBe(
      `photo at ${row.photoUrl}`,
    );
    expect(d.cutOutPhoto.mock.calls[0][1]).toBe(standIn);

    expect(d.storeAsset).toHaveBeenCalledOnce();
    const [bytes, mime, prefix] = d.storeAsset.mock.calls[0];
    expect(bytes).toBe(PNG);
    expect([mime, prefix]).toEqual(["image/png", "masks"]);
    expect(d.completeCutout.mock.calls).toEqual([
      ["a", "t-a", "https://storage.test/masks/mask.png"],
    ]);
    expect(d.failCutout).not.toHaveBeenCalled();
    expect(d.log).not.toHaveBeenCalled();
  });

  it("the lease is renewed while a cut-out runs", async () => {
    vi.useFakeTimers();
    const work = held<{ png: Uint8Array; width: number; height: number }>();
    const d = deps([claimed("a")], {
      cutOutPhoto: vi.fn(() => work.promise),
    });
    const loop = start(d);
    loop.wake();
    await settle();
    expect(d.renewCutoutLease).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(d.renewCutoutLease.mock.calls).toEqual([["a", "t-a", 120]]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(d.renewCutoutLease).toHaveBeenCalledTimes(3);

    work.resolve({ png: PNG, width: 300, height: 200 });
    await settle();
    expect(d.completeCutout).toHaveBeenCalledOnce();
    // Once it has landed, the lease is let go.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(d.renewCutoutLease).toHaveBeenCalledTimes(3);
  });

  it("a cut-out that takes longer than two minutes fails as took too long", async () => {
    vi.useFakeTimers();
    const work = held<{ png: Uint8Array; width: number; height: number }>();
    const d = deps([claimed("a")], {
      cutOutPhoto: vi.fn(() => work.promise),
    });
    const loop = start(d);
    loop.wake();
    await vi.advanceTimersByTimeAsync(119_000);
    expect(d.failCutout).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_500);
    expect(d.failCutout.mock.calls).toEqual([["a", "t-a", "timeout"]]);
    expect(d.completeCutout).not.toHaveBeenCalled();
    expect(d.storeAsset).not.toHaveBeenCalled();
    work.resolve({ png: PNG, width: 300, height: 200 });
    await settle();
  });

  it("the model's first fetch is not held to the two minutes", async () => {
    vi.useFakeTimers();
    const model = held<Segmenter>();
    const d = deps([claimed("a")], {
      pickSegmenter: vi.fn(() => model.promise),
    });
    const loop = start(d);
    loop.wake();
    // Ten minutes of fetching: still running, its lease kept.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(d.failCutout).not.toHaveBeenCalled();
    expect(d.renewCutoutLease.mock.calls.length).toBeGreaterThanOrEqual(19);

    model.resolve(standIn);
    await settle();
    expect(d.completeCutout.mock.calls).toEqual([
      ["a", "t-a", "https://storage.test/masks/mask.png"],
    ]);
  });

  it("after a cut-out times out, the next one waits until the first has let go", async () => {
    vi.useFakeTimers();
    const first = held<{ png: Uint8Array; width: number; height: number }>();
    const late = new Uint8Array([9, 9, 9]);
    const cutOutPhoto = vi
      .fn(async (_bytes: Uint8Array, _segmenter: Segmenter) => ({
        png: PNG,
        width: 300,
        height: 200,
      }))
      .mockImplementationOnce(() => first.promise);
    const d = deps([claimed("a"), claimed("b")], { cutOutPhoto });
    const loop = start(d);
    loop.wake();
    await vi.advanceTimersByTimeAsync(121_000);
    expect(d.failCutout.mock.calls).toEqual([["a", "t-a", "timeout"]]);

    // The model is still at work on the first photo: sweeps and wakes come
    // and go, and the second is not started beside it.
    loop.wake();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(cutOutPhoto).toHaveBeenCalledOnce();
    expect(d.completeCutout).not.toHaveBeenCalled();

    first.resolve({ png: late, width: 300, height: 200 });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(cutOutPhoto).toHaveBeenCalledTimes(2);
    expect(d.completeCutout.mock.calls).toEqual([
      ["b", "t-b", "https://storage.test/masks/mask.png"],
    ]);
    // What the first one made in the end is not kept.
    expect(d.storeAsset.mock.calls.map((call) => call[0])).toEqual([PNG]);
    expect(d.failCutout).toHaveBeenCalledOnce();
  });

  it("a failure the segmenter reports is final: no second attempt", async () => {
    for (const code of ["photo", "runtime", "model-mismatch"] as const) {
      const d = deps([claimed("a")], {
        cutOutPhoto: vi.fn(async () => {
          throw new CutoutFailure(code);
        }),
      });
      const loop = start(d);
      loop.wake();
      await loop.idle();
      loop.wake();
      await loop.idle();

      expect(d.failCutout.mock.calls).toEqual([["a", "t-a", code]]);
      expect(d.cutOutPhoto).toHaveBeenCalledOnce();
      expect(d.completeCutout).not.toHaveBeenCalled();
      expect(d.storeAsset).not.toHaveBeenCalled();
    }
  });

  it("a model that cannot be fetched fails the row as could not fetch, and the next row is taken", async () => {
    const pickSegmenter = vi
      .fn(async () => standIn)
      .mockImplementationOnce(async () => {
        throw new CutoutFailure("model-unreachable");
      });
    const d = deps([claimed("a"), claimed("b")], { pickSegmenter });
    const loop = start(d);
    loop.wake();
    await loop.idle();

    expect(d.failCutout.mock.calls).toEqual([
      ["a", "t-a", "model-unreachable"],
    ]);
    expect(d.completeCutout.mock.calls.map((call) => call[0])).toEqual(["b"]);
  });

  it("an error nobody named is logged and fails the row as something went wrong", async () => {
    const refused = new Error("AccessDenied: the bucket said no to key 9f3a");
    const gone = new Error("no file at that address");
    for (const overrides of [
      { storeAsset: vi.fn(async () => Promise.reject(refused)) },
      { fetchAsset: vi.fn(async () => Promise.reject(gone)) },
    ]) {
      const error = "storeAsset" in overrides ? refused : gone;
      const d = deps([claimed("a")], overrides);
      const loop = start(d);
      loop.wake();
      await loop.idle();

      // The row keeps a code; what went wrong goes to the log only.
      expect(d.failCutout.mock.calls).toEqual([["a", "t-a", "other"]]);
      expect(d.completeCutout).not.toHaveBeenCalled();
      expect(d.log).toHaveBeenCalledOnce();
      expect(d.log.mock.calls[0][0]).toEqual(expect.any(String));
      expect(d.log.mock.calls[0][1]).toBe(error);
    }
  });

  it("when the lease is lost, nothing more is written for that row", async () => {
    vi.useFakeTimers();
    const work = held<{ png: Uint8Array; width: number; height: number }>();
    const d = deps([claimed("a")], {
      cutOutPhoto: vi.fn(() => work.promise),
      renewCutoutLease: vi.fn(async () => false),
    });
    const loop = start(d);
    loop.wake();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(d.renewCutoutLease).toHaveBeenCalledOnce();

    work.resolve({ png: PNG, width: 300, height: 200 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(d.completeCutout).not.toHaveBeenCalled();
    expect(d.failCutout).not.toHaveBeenCalled();
    // And it stops asking for a lease it no longer holds.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(d.renewCutoutLease).toHaveBeenCalledOnce();
  });

  it("a row gone by the time its mask lands is not then failed", async () => {
    const d = deps([claimed("a"), claimed("b")], {
      completeCutout: vi.fn(async (id: string) => id !== "a"),
    });
    const loop = start(d);
    loop.wake();
    await loop.idle();
    expect(d.failCutout).not.toHaveBeenCalled();
    expect(d.completeCutout.mock.calls.map((call) => call[0])).toEqual([
      "a",
      "b",
    ]);
  });

  it("the sweep requeues expired leases of this segmenter only", async () => {
    vi.useFakeTimers();
    const queue: ClaimedCutout[] = [];
    const d = deps(queue);
    start(d);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(d.requeueExpiredCutouts).not.toHaveBeenCalled();

    // What the sweep put back is picked up without a wake.
    queue.push(claimed("back"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(d.requeueExpiredCutouts.mock.calls).toEqual([[SEGMENTER]]);
    expect(d.completeCutout.mock.calls.map((call) => call[0])).toEqual([
      "back",
    ]);

    await vi.advanceTimersByTimeAsync(40_000);
    expect(d.requeueExpiredCutouts.mock.calls).toEqual([
      [SEGMENTER],
      [SEGMENTER],
      [SEGMENTER],
    ]);
  });

  it("a claim or a sweep that fails is logged and tried again on the next sweep", async () => {
    vi.useFakeTimers();
    const queue = [claimed("a")];
    const claimCutouts = vi
      .fn(async (_segmenter: string, limit: number, _leaseSec: number) =>
        queue.splice(0, limit),
      )
      .mockImplementationOnce(async () => {
        throw new Error("the database blinked");
      });
    const requeueExpiredCutouts = vi
      .fn(async (_segmenter: string) => 0)
      .mockImplementationOnce(async () => {
        throw new Error('relation "PhotoCutout" does not exist');
      });
    const d = deps(queue, { claimCutouts, requeueExpiredCutouts });
    const loop = start(d);
    loop.wake();
    await settle();
    expect(d.completeCutout).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(41_000);
    expect(d.log.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(d.completeCutout.mock.calls.map((call) => call[0])).toEqual(["a"]);
  });

  it("a stopped loop claims nothing more", async () => {
    vi.useFakeTimers();
    const d = deps([claimed("a")]);
    const loop = start(d);
    loop.stop();
    loop.wake();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(d.claimCutouts).not.toHaveBeenCalled();
    expect(d.requeueExpiredCutouts).not.toHaveBeenCalled();
  });
});

describe("ensureCutoutWorker", () => {
  const slots = () =>
    Object.keys(globalThis).filter((key) => /cutout/i.test(key));
  const globals = globalThis as Record<string, unknown>;
  let made: ({ stop(): void } | null)[] = [];

  beforeEach(() => {
    world.database = true;
    world.mode = "fake";
    for (const fake of Object.values(repository)) fake.mockClear();
  });

  afterEach(() => {
    for (const loop of made) loop?.stop();
    made = [];
    for (const key of slots()) delete globals[key];
    vi.useRealTimers();
    vi.resetModules();
  });

  const ensure = async () => {
    const { ensureCutoutWorker } = await import("@/server/cutout-worker");
    const loop = ensureCutoutWorker();
    made.push(loop);
    return loop;
  };

  it("with cut-outs off there is no loop", async () => {
    vi.useFakeTimers();
    world.mode = "off";
    expect(await ensure()).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(repository.claimCutouts).not.toHaveBeenCalled();
    expect(repository.requeueExpiredCutouts).not.toHaveBeenCalled();
  });

  it("without a database there is no loop", async () => {
    world.database = false;
    expect(await ensure()).toBeNull();
  });

  it("the loop claims and sweeps for the segmenter this Kiln runs, every 20 seconds", async () => {
    vi.useFakeTimers();
    const loop = await ensure();
    expect(loop).not.toBeNull();
    expect(await ensure()).toBe(loop);
    loop?.wake();
    await vi.advanceTimersByTimeAsync(20_500);
    expect(repository.requeueExpiredCutouts.mock.calls).toEqual([["fake"]]);
    expect(repository.claimCutouts.mock.calls.length).toBeGreaterThan(0);
    for (const call of repository.claimCutouts.mock.calls as unknown[][]) {
      expect(call.slice(0, 2)).toEqual(["fake", 1]);
    }
  });

  it("a change of code restarts the loop", async () => {
    vi.useFakeTimers();
    const first = await ensure();
    expect(first).not.toBeNull();
    expect(await ensure()).toBe(first);

    vi.resetModules();
    const next = await ensure();
    expect(next).not.toBeNull();
    expect(next).not.toBe(first);
    expect(await ensure()).toBe(next);

    // The old loop was stopped: one loop sweeps, not two.
    await settle();
    repository.requeueExpiredCutouts.mockClear();
    await vi.advanceTimersByTimeAsync(20_500);
    expect(repository.requeueExpiredCutouts).toHaveBeenCalledOnce();
  });

  it("the loop's module reaches no provider, no key scope and nothing of the paid queue", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const source = readFileSync(
      join(process.cwd(), "src/server/cutout-worker.ts"),
      "utf8",
    );
    expect(source).not.toMatch(
      /@\/providers\/(registry|keys)|@\/server\/provider-keys|@\/server\/generation-|withStarterKeys|withMakerKeys|markCallStarted/,
    );
  });
});
