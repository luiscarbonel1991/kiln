import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  alive,
  childEvents,
  childReport,
  endChildren,
  flatPhoto,
  greys,
  pngHeader,
  runnerModule,
  type StandIn,
  standIn,
  started,
  until,
  workDir,
} from "@/server/cutout/__tests__/stand-ins/harness";
import type { ClaimedCutout } from "@/server/cutout-repository";

// The real loop with the real runner and the real ImageMagick steps, the
// cut-out process stood in by a script and the repository by a record of
// calls: no database, no storage, no model. The database's side of the same
// cases is cutout-child.db.test.ts. One case per way a cut-out
// process can fail its row, and what the loop does next.

// The real runtime is never loaded here: a case that reached it would throw.
vi.mock("onnxruntime-node", () => {
  throw new Error("a test loaded the real runtime");
});

const { createCutoutLoop } = await import("@/server/cutout-worker");
const { cutOutPhoto } = await import("@/server/cutout/cut-out");
const SEGMENTER = "test-process";
// Flat photos: the stand-in answers their red as the mask.
const PHOTO = flatPhoto("120x80", "#C82814");

const claimed = (id: string): ClaimedCutout => ({
  id: `row-${id}-7f3a`,
  leaseToken: `t-${id}`,
  attempt: 1,
  makerId: `maker-of-${id}-91c2`,
  productId: `product-${id}-55d0`,
  photoUrl: `https://storage.test/products/${id}-e4b8.png`,
});

let work = workDir();
let loops: { stop(): void }[] = [];

beforeEach(() => {
  work = workDir();
});

afterEach(() => {
  for (const loop of loops) loop.stop();
  loops = [];
  // Whatever a failed case left is ended; a passing case left nothing.
  const left = endChildren(work.dir);
  work.remove();
  expect(left).toEqual([]);
});

// A loop whose rows are cut out, in order, by the given children: the first
// row by the first, the second by the second (the last one serves the rest).
// Each child has a model path of its own in this test's folder.
// firstTimeoutMs is the first row's own limit: a short one must not reach the
// healthy child after it, which on a busy machine takes a second to start and
// answer.
async function loopOn(
  queue: ClaimedCutout[],
  children: (StandIn | { entry: string })[],
  overrides: {
    timeoutMs?: number;
    firstTimeoutMs?: number;
    renewMs?: number;
    renewCutoutLease?: (id: string) => Promise<boolean>;
  } = {},
) {
  const { createCutoutRunner, childSegmenter } = await runnerModule();
  const segmenters = children.map((child, index) =>
    childSegmenter({
      id: SEGMENTER,
      modelPath: `${work.dir}/model-${index}.onnx`,
      runner: createCutoutRunner({
        entry: typeof child === "string" ? standIn(child) : child.entry,
        log: () => {},
      }),
      log: () => {},
    }),
  );
  let asked = 0;
  const fakes = {
    claimCutouts: vi.fn(
      async (_segmenter: string, limit: number, _leaseSec: number) =>
        queue.splice(0, limit),
    ),
    renewCutoutLease: vi.fn(
      async (id: string, _token: string, _leaseSec: number) =>
        overrides.renewCutoutLease ? overrides.renewCutoutLease(id) : true,
    ),
    completeCutout: vi.fn(
      async (_id: string, _token: string, _maskUrl: string) => true,
    ),
    failCutout: vi.fn(
      async (_id: string, _token: string, _code: string) => true,
    ),
    requeueExpiredCutouts: vi.fn(async (_segmenter: string) => 0),
    fetchAsset: vi.fn(async (_url: string) => ({ bytes: PHOTO })),
    storeAsset: vi.fn(
      async (bytes: Uint8Array, _mime: string, prefix: string) =>
        `https://storage.test/${prefix}/${bytes.length}.png`,
    ),
    log: vi.fn((_message: string, _error?: unknown) => {}),
  };
  const loop = createCutoutLoop({
    segmenter: SEGMENTER,
    leaseSec: 120,
    renewMs: overrides.renewMs ?? 30_000,
    sweepMs: 20_000,
    // Read by the loop for each row, once its segmenter is picked.
    get timeoutMs() {
      const usual = overrides.timeoutMs ?? 120_000;
      return asked <= 1 ? (overrides.firstTimeoutMs ?? usual) : usual;
    },
    ...fakes,
    pickSegmenter: async () =>
      segmenters[Math.min(asked++, segmenters.length - 1)],
    cutOutPhoto,
  });
  loops.push(loop);
  return { loop, ...fakes };
}

describe("the cut-out loop and its process", () => {
  it("the child's answer becomes the stored mask: a grey PNG of the photo's own size", async () => {
    const row = claimed("a");
    const d = await loopOn([row], ["answers"]);
    d.loop.wake();
    await d.loop.idle();

    expect(d.failCutout).not.toHaveBeenCalled();
    expect(d.storeAsset).toHaveBeenCalledOnce();
    const [png, mime, prefix] = d.storeAsset.mock.calls[0];
    expect([mime, prefix]).toEqual(["image/png", "masks"]);
    expect(pngHeader(png)).toEqual({
      width: 120,
      height: 80,
      bitDepth: 8,
      colourType: 0,
    });
    // The photo's red (0xC8) is what the stand-in answered for every pixel.
    expect(greys(png)).toEqual(new Set([200]));
    expect(d.completeCutout.mock.calls).toEqual([
      [row.id, row.leaseToken, `https://storage.test/masks/${png.length}.png`],
    ]);
  });

  it("when the loop has nothing left to run, no cut-out process is alive", async () => {
    const d = await loopOn([claimed("a")], ["answers"]);
    d.loop.wake();
    await d.loop.idle();

    const children = started(work.dir);
    expect(children).toHaveLength(1);
    expect(alive(children[0].pid)).toBe(false);
  });

  it("the next row's child starts only after the previous one has exited, oldest row first", async () => {
    const rows = ["a", "b", "c"].map(claimed);
    const d = await loopOn([...rows], ["records"]);
    d.loop.wake();
    d.loop.wake();
    await d.loop.idle();

    expect(d.completeCutout.mock.calls.map((call) => call[0])).toEqual(
      rows.map((row) => row.id),
    );
    const events = childEvents(work.dir);
    expect(events.map((event) => event.event)).toEqual([
      "start",
      "end",
      "start",
      "end",
      "start",
      "end",
    ]);
    expect(new Set(events.map((event) => event.pid)).size).toBe(3);
  });

  it("nothing of the row, its studio or its product reaches the child", async () => {
    const row = claimed("a");
    const d = await loopOn([row], ["reports-env"]);
    d.loop.wake();
    await d.loop.idle();
    expect(d.completeCutout).toHaveBeenCalledOnce();

    const report = childReport(work.dir);
    expect(report.argv).toEqual([`${work.dir}/model-0.onnx`]);
    const said = JSON.stringify(report);
    for (const hidden of [
      row.id,
      row.leaseToken,
      row.makerId,
      row.productId,
      row.photoUrl,
      "storage.test",
    ]) {
      expect(said).not.toContain(hidden);
    }
  });

  const ENDINGS: [title: string, child: StandIn, code: string][] = [
    ["exits with an error code", "exits-1", "crashed"],
    ["exits cleanly without a mask", "exits-0-silent", "crashed"],
    ["answers something that is not a mask", "short-answer", "crashed"],
    ["is ended by a signal other than SIGKILL", "terms-itself", "crashed"],
    ["is killed by a SIGKILL Kiln did not send", "kills-itself", "memory"],
    ["reports that the runtime could not allocate", "says-memory", "memory"],
    ["aborts on a full JavaScript heap", "heap-abort", "memory"],
    ["ends before it reads its photo", "ignores-stdin", "crashed"],
    ["reports that the runtime would not load", "says-runtime", "runtime"],
  ];

  for (const [title, child, code] of ENDINGS) {
    it(`a child that ${title} fails its row as ${code}, once, and the next row is cut out`, async () => {
      const [first, second] = [claimed("a"), claimed("b")];
      const d = await loopOn([first, second], [child, "answers"]);
      d.loop.wake();
      await d.loop.idle();

      expect(d.failCutout.mock.calls).toEqual([
        [first.id, first.leaseToken, code],
      ]);
      expect(d.completeCutout.mock.calls.map((call) => call[0])).toEqual([
        second.id,
      ]);
      // One child each: the one that died was not started again.
      expect(started(work.dir)).toHaveLength(2);
      expect(d.storeAsset).toHaveBeenCalledOnce();
    });
  }

  it("a child that cannot be started fails its row as a machine that cannot run it, and the next row is cut out", async () => {
    const [first, second] = [claimed("a"), claimed("b")];
    const d = await loopOn(
      [first, second],
      [{ entry: `${work.dir}/no-such-entry.mjs` }, "answers"],
    );
    d.loop.wake();
    await d.loop.idle();

    expect(d.failCutout.mock.calls).toEqual([
      [first.id, first.leaseToken, "runtime"],
    ]);
    expect(d.completeCutout.mock.calls.map((call) => call[0])).toEqual([
      second.id,
    ]);
  });

  it("a child that does not answer within the limit is killed, its row fails as took too long, and the next row is cut out at once", async () => {
    const [first, second] = [claimed("a"), claimed("b")];
    const d = await loopOn([first, second], ["never-answers", "answers"], {
      // Short, but long enough for the child to start.
      firstTimeoutMs: 1_500,
    });
    const at = Date.now();
    d.loop.wake();
    await d.loop.idle();

    expect(d.failCutout.mock.calls).toEqual([
      [first.id, first.leaseToken, "timeout"],
    ]);
    expect(d.completeCutout.mock.calls.map((call) => call[0])).toEqual([
      second.id,
    ]);
    // Nobody waited for the first child to finish by itself: it was killed.
    const children = started(work.dir);
    expect(children).toHaveLength(2);
    expect(children.every((child) => !alive(child.pid))).toBe(true);
    expect(Date.now() - at).toBeLessThan(4_000);
  }, 10_000);

  it("when a row's lease is lost its child is killed at once, nothing is written for it, and the next row is cut out", async () => {
    const [first, second] = [claimed("a"), claimed("b")];
    const d = await loopOn([first, second], ["never-answers", "answers"], {
      // Far away: it is the lost lease that ends the child, not the limit.
      timeoutMs: 60_000,
      renewMs: 100,
      // Held until the child is running, then lost.
      renewCutoutLease: async (id) =>
        id !== first.id || started(work.dir).length === 0,
    });
    d.loop.wake();
    expect(await until(() => started(work.dir).length >= 1)).toBe(true);
    const [child] = started(work.dir);
    expect(await until(() => !alive(child.pid), 3_000)).toBe(true);
    await d.loop.idle();

    expect(d.failCutout).not.toHaveBeenCalled();
    expect(d.completeCutout.mock.calls.map((call) => call[0])).toEqual([
      second.id,
    ]);
    expect(d.storeAsset).toHaveBeenCalledOnce();
    expect(started(work.dir).every((one) => !alive(one.pid))).toBe(true);
  }, 10_000);
});
