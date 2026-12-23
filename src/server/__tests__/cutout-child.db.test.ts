import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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

// Cut-outs through the cut-out process on the throwaway Postgres (see
// project-repository.db.test.ts): the real loop, repository, runner and
// ImageMagick, with a script standing in for the process and storage in
// memory. Each case claims under a segmenter id of its own, so no other loop
// or test takes its rows. What is asserted is the row a person's panel reads:
// how it ends, that a child's death is final, and that the next row runs.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

const storage = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  stored: [] as { url: string; mime: string; prefix: string }[],
}));
vi.mock("@/providers/asset-bytes", async (original) => ({
  ...(await original<typeof import("@/providers/asset-bytes")>()),
  fetchAsset: async (url: string) => {
    const bytes = storage.files.get(url);
    if (!bytes) throw new Error(`no file at ${url}`);
    return { bytes: Buffer.from(bytes), base64: "", mime: "image/png" };
  },
  storeAsset: async (bytes: Uint8Array, mime: string, prefix: string) => {
    const url = `https://storage.test/${prefix}/${randomUUID()}.png`;
    storage.stored.push({ url, mime, prefix });
    storage.files.set(url, new Uint8Array(bytes));
    return url;
  },
}));

// The real runtime is never loaded here: a case that reached it would throw.
vi.mock("onnxruntime-node", () => {
  throw new Error("a test loaded the real runtime");
});

describe.skipIf(!enabled)(
  "cut-outs through the cut-out process (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const products = await import("@/server/product-repository");
    const { Product } = await import("@/domain/product");
    const { fetchAsset, storeAsset } = await import("@/providers/asset-bytes");
    const repo = await import("@/server/cutout-repository");
    const { createCutoutLoop } = await import("@/server/cutout-worker");
    const { cutOutPhoto } = await import("@/server/cutout/cut-out");
    const run = randomUUID().slice(0, 8);
    let a = { id: "" };
    let b = { id: "" };
    let made = 0;
    let work = workDir();
    let loops: { stop(): void }[] = [];

    async function photoProduct(maker: { id: string }, colour: string) {
      const sku = `PROC-${run}-${made++}`;
      const url = `https://storage.test/products/${sku}.png`;
      storage.files.set(url, flatPhoto("120x80", colour));
      const [saved] = await products.upsertProducts(maker, [
        Product.parse({
          id: `pkg:${sku}`,
          sku,
          name: `Round coaster ${sku}`,
          family: "Kitchen",
          dimensions: { w: 4, h: 4, unit: "in" },
          shape: "round",
          material: "cork",
          treatment: "engraved",
          colours: [{ key: "cork", name: "Cork", face: "#C9A27A" }],
          defaultColour: "cork",
          typography: { family: "Fraunces" },
          source: { kind: "photo", assetUrl: url },
        }),
      ]);
      return { id: saved.id, url };
    }

    // Queues one row per product under a segmenter of this case's own, the
    // first the oldest.
    async function queued(
      segmenter: string,
      ...items: { maker: { id: string }; productId: string }[]
    ) {
      for (const [index, item] of items.entries()) {
        await repo.queueCutout(item.maker, item.productId, segmenter);
        await db.photoCutout.updateMany({
          where: { productId: item.productId },
          data: {
            createdAt: new Date(Date.now() - (items.length - index) * 60_000),
          },
        });
      }
    }

    // A loop over the real repository whose rows are cut out, in order, by
    // the given children (the last one serves the rest). firstTimeoutMs is the
    // first row's own limit: a short one must not reach the healthy child
    // after it, which on a busy machine takes a second to start and answer.
    async function loopFor(
      segmenter: string,
      children: (StandIn | { entry: string })[],
      limits: {
        timeoutMs?: number;
        firstTimeoutMs?: number;
        renewMs?: number;
      } = {},
    ) {
      const { createCutoutRunner, childSegmenter } = await runnerModule();
      const segmenters = children.map((child, index) =>
        childSegmenter({
          id: segmenter,
          modelPath: `${work.dir}/model-${index}.onnx`,
          runner: createCutoutRunner({
            entry: typeof child === "string" ? standIn(child) : child.entry,
            log: () => {},
          }),
          log: () => {},
        }),
      );
      let asked = 0;
      const loop = createCutoutLoop({
        segmenter,
        leaseSec: 120,
        renewMs: limits.renewMs ?? 30_000,
        sweepMs: 20_000,
        // Read by the loop for each row, once its segmenter is picked.
        get timeoutMs() {
          const usual = limits.timeoutMs ?? 120_000;
          return asked <= 1 ? (limits.firstTimeoutMs ?? usual) : usual;
        },
        claimCutouts: repo.claimCutouts,
        renewCutoutLease: repo.renewCutoutLease,
        completeCutout: repo.completeCutout,
        failCutout: repo.failCutout,
        requeueExpiredCutouts: repo.requeueExpiredCutouts,
        fetchAsset,
        storeAsset,
        pickSegmenter: async () =>
          segmenters[Math.min(asked++, segmenters.length - 1)],
        cutOutPhoto,
        log: () => {},
      });
      loops.push(loop);
      return loop;
    }

    const rowOf = (productId: string) =>
      db.photoCutout.findFirstOrThrow({ where: { productId } });
    const ownSegmenter = () => `test-${randomUUID().slice(0, 12)}`;

    beforeAll(async () => {
      a = await db.maker.create({
        data: {
          slug: `cutout-proc-a-${run}`,
          name: "Cut-out process A",
          monthlyCapCents: 500,
        },
        select: { id: true },
      });
      b = await db.maker.create({
        data: {
          slug: `cutout-proc-b-${run}`,
          name: "Cut-out process B",
          monthlyCapCents: 500,
        },
        select: { id: true },
      });
    });

    beforeEach(() => {
      work = workDir();
      storage.stored.length = 0;
    });

    afterEach(() => {
      for (const loop of loops) loop.stop();
      loops = [];
      // Whatever a failed case left is ended; a passing case left nothing.
      const left = endChildren(work.dir);
      work.remove();
      expect(left).toEqual([]);
    });

    afterAll(async () => {
      const makerId = { in: [a.id, b.id] };
      // A product takes its cut-outs with it.
      await db.product.deleteMany({ where: { makerId } });
      await db.maker.deleteMany({ where: { id: makerId } });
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
      ["never answers within the limit", "never-answers", "timeout"],
    ];

    for (const [title, child, code] of ENDINGS) {
      it(`a child that ${title}: the row ends failed as ${code} on its first attempt, no sweep requeues it, and the next row is done`, async () => {
        const segmenter = ownSegmenter();
        const first = await photoProduct(a, "#C82814");
        const second = await photoProduct(a, "#50A0C8");
        await queued(
          segmenter,
          { maker: a, productId: first.id },
          { maker: a, productId: second.id },
        );

        const loop = await loopFor(segmenter, [child, "answers"], {
          // Only the child that never answers is held to a short limit, and
          // one that leaves it the time to start.
          firstTimeoutMs: code === "timeout" ? 1_500 : undefined,
        });
        loop.wake();
        await loop.idle();

        const failed = await rowOf(first.id);
        expect(failed).toMatchObject({
          makerId: a.id,
          status: "failed",
          error: code,
          maskUrl: null,
          // The attempt it was claimed on: the failure counted for nothing.
          attempt: 1,
          leaseToken: null,
          leaseUntil: null,
        });
        expect(failed.finishedAt).toBeInstanceOf(Date);

        // A death the loop saw is final: the sweep has nothing to put back,
        // and nothing claims the row again.
        expect(await repo.requeueExpiredCutouts(segmenter)).toBe(0);
        expect(await repo.claimCutouts(segmenter, 5, 60)).toEqual([]);
        expect(await rowOf(first.id)).toMatchObject({
          status: "failed",
          error: code,
          attempt: 1,
        });

        // The server's process went on: the next row was cut out.
        const done = await rowOf(second.id);
        expect(done).toMatchObject({ status: "done", error: null });
        const mask = storage.files.get(done.maskUrl ?? "");
        if (!mask) throw new Error("no mask in storage");
        expect(pngHeader(mask)).toMatchObject({ width: 120, height: 80 });
        expect(greys(mask)).toEqual(new Set([0x50]));
        expect(storage.stored).toHaveLength(1);
        // One child each, both gone.
        expect(started(work.dir)).toHaveLength(2);
        expect(started(work.dir).every((one) => !alive(one.pid))).toBe(true);

        // Try again is the person's: it starts the row from nothing.
        const again = await repo.queueCutout(a, first.id, segmenter);
        expect(again).toMatchObject({ id: failed.id, status: "queued" });
        expect((await rowOf(first.id)).attempt).toBe(0);
        await db.photoCutout.deleteMany({ where: { id: failed.id } });
      }, 15_000);
    }

    it("a child that cannot be started: the row ends failed as a machine that cannot run it, and the next row is done", async () => {
      const segmenter = ownSegmenter();
      const first = await photoProduct(a, "#C82814");
      const second = await photoProduct(a, "#50A0C8");
      await queued(
        segmenter,
        { maker: a, productId: first.id },
        { maker: a, productId: second.id },
      );

      const loop = await loopFor(segmenter, [
        { entry: `${work.dir}/no-such-entry.mjs` },
        "answers",
      ]);
      loop.wake();
      await loop.idle();

      expect(await rowOf(first.id)).toMatchObject({
        status: "failed",
        error: "runtime",
        attempt: 1,
      });
      expect(await repo.requeueExpiredCutouts(segmenter)).toBe(0);
      expect((await rowOf(second.id)).status).toBe("done");
    });

    it("a product deleted while its cut-out's child runs: the child is killed, nothing is written, and the next row is done", async () => {
      const segmenter = ownSegmenter();
      const first = await photoProduct(a, "#C82814");
      const second = await photoProduct(a, "#50A0C8");
      await queued(
        segmenter,
        { maker: a, productId: first.id },
        { maker: a, productId: second.id },
      );

      const loop = await loopFor(segmenter, ["never-answers", "answers"], {
        // Far away: it is the lost lease that ends the child, not the limit.
        timeoutMs: 60_000,
        renewMs: 100,
      });
      loop.wake();
      expect(await until(() => started(work.dir).length === 1)).toBe(true);
      const [child] = started(work.dir);
      expect(alive(child.pid)).toBe(true);

      // The row goes with its product; the next renewal finds no lease.
      expect(await products.deleteProduct(a, first.id)).toEqual({
        deleted: true,
      });
      expect(await until(() => !alive(child.pid), 3_000)).toBe(true);
      await loop.idle();

      expect(
        await db.photoCutout.count({ where: { productId: first.id } }),
      ).toBe(0);
      expect((await rowOf(second.id)).status).toBe("done");
      // Only the second row's mask was ever stored.
      expect(storage.stored).toHaveLength(1);
    }, 15_000);

    it("a mask from the cut-out process is stored as the photo's own size in grey, and no process is left when the loop has nothing more", async () => {
      const segmenter = ownSegmenter();
      const product = await photoProduct(a, "#C82814");
      await queued(segmenter, { maker: a, productId: product.id });

      const loop = await loopFor(segmenter, ["answers"]);
      loop.wake();
      await loop.idle();

      const row = await rowOf(product.id);
      expect(row).toMatchObject({
        makerId: a.id,
        status: "done",
        segmenter,
        error: null,
        attempt: 1,
      });
      expect(storage.stored).toEqual([
        { url: row.maskUrl, mime: "image/png", prefix: "masks" },
      ]);
      const mask = storage.files.get(row.maskUrl ?? "") ?? PNG_NONE;
      expect(pngHeader(mask)).toEqual({
        width: 120,
        height: 80,
        bitDepth: 8,
        colourType: 0,
      });
      expect(greys(mask)).toEqual(new Set([0xc8]));
      const children = started(work.dir);
      expect(children).toHaveLength(1);
      expect(alive(children[0].pid)).toBe(false);
    });

    it("a row put back in the queue under the loop: its child is killed, nothing is written by the old lease, and the next row is done", async () => {
      const segmenter = ownSegmenter();
      const first = await photoProduct(a, "#C82814");
      const second = await photoProduct(a, "#50A0C8");
      await queued(
        segmenter,
        { maker: a, productId: first.id },
        { maker: a, productId: second.id },
      );

      const loop = await loopFor(segmenter, ["never-answers", "answers"], {
        timeoutMs: 60_000,
        renewMs: 100,
      });
      loop.wake();
      expect(await until(() => started(work.dir).length === 1)).toBe(true);
      const [child] = started(work.dir);

      // As a sweep elsewhere would: this row only, its lease taken away, and
      // the row kept out of this loop's reach under another segmenter's name.
      const parked = ownSegmenter();
      await db.photoCutout.updateMany({
        where: { productId: first.id, makerId: a.id },
        data: {
          status: "queued",
          leaseToken: null,
          leaseUntil: null,
          segmenter: parked,
        },
      });
      expect(await until(() => !alive(child.pid), 3_000)).toBe(true);
      await loop.idle();

      // Nothing was written for it: not failed, not finished.
      expect(await rowOf(first.id)).toMatchObject({
        status: "queued",
        error: null,
        maskUrl: null,
        segmenter: parked,
      });
      expect((await rowOf(second.id)).status).toBe("done");
      expect(storage.stored).toHaveLength(1);
    }, 15_000);

    it("two studios share one queue, oldest first, one child at a time, and each mask lands on its own studio's row", async () => {
      const segmenter = ownSegmenter();
      const older = await photoProduct(b, "#C82814");
      const newer = await photoProduct(a, "#50A0C8");
      await queued(
        segmenter,
        { maker: b, productId: older.id },
        { maker: a, productId: newer.id },
      );

      const loop = await loopFor(segmenter, ["reports-env"]);
      loop.wake();
      await loop.idle();

      const [first, second] = [await rowOf(older.id), await rowOf(newer.id)];
      expect(first).toMatchObject({ makerId: b.id, status: "done" });
      expect(second).toMatchObject({ makerId: a.id, status: "done" });
      // Oldest first across studios, and never two children at once.
      expect(first.finishedAt?.getTime()).toBeLessThanOrEqual(
        second.startedAt?.getTime() ?? 0,
      );
      const events = childEvents(work.dir);
      expect(events.map((event) => event.event)).toEqual([
        "start",
        "end",
        "start",
        "end",
      ]);
      // Each studio's mask is its own photo's, on its own row.
      expect(greys(storage.files.get(first.maskUrl ?? "") ?? PNG_NONE)).toEqual(
        new Set([0xc8]),
      );
      expect(
        greys(storage.files.get(second.maskUrl ?? "") ?? PNG_NONE),
      ).toEqual(new Set([0x50]));

      // The child was told nothing of either studio, row or product.
      const said = JSON.stringify(childReport(work.dir));
      for (const hidden of [
        a.id,
        b.id,
        first.id,
        second.id,
        older.id,
        newer.id,
        older.url,
        newer.url,
        "storage.test",
        "kiln_test",
      ]) {
        expect(said).not.toContain(hidden);
      }

      // And neither studio reads the other's cut-out.
      expect(await repo.cutoutOf(a, older.id, older.url)).toBeNull();
      expect(await repo.cutoutOf(b, newer.id, newer.url)).toBeNull();
      expect(await repo.cutoutOf(b, older.id, older.url)).toMatchObject({
        id: first.id,
      });
      // Nor requeues it.
      expect(await repo.queueCutout(a, older.id, ownSegmenter())).toBeNull();
      expect(await rowOf(older.id)).toMatchObject({
        status: "done",
        segmenter,
      });
    }, 15_000);
  },
);

// Nothing a mask could be: reading it fails the case that found no mask.
const PNG_NONE = new Uint8Array(0);
