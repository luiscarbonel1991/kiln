import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  endChildren,
  runnerModule,
  standIn,
  started,
  workDir,
} from "@/server/cutout/__tests__/stand-ins/harness";
import type { Segmenter } from "@/server/cutout/segmenter";

// A cut-out from queued to done on the throwaway Postgres (see
// project-repository.db.test.ts), with the real loop, repository and
// ImageMagick. Storage is in memory, the segmenter is the stand-in under an
// id of this file's own (so no other loop or claim takes these rows), and
// every way to a paid model is watched.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

const storage = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  stored: [] as { url: string; mime: string; prefix: string }[],
  fetched: [] as string[],
}));
vi.mock("@/providers/asset-bytes", async (original) => ({
  ...(await original<typeof import("@/providers/asset-bytes")>()),
  fetchAsset: async (url: string) => {
    storage.fetched.push(url);
    const bytes = storage.files.get(url);
    if (!bytes) throw new Error(`no file at ${url}`);
    return { bytes: Buffer.from(bytes), base64: "", mime: "image/png" };
  },
  storeAsset: async (bytes: Uint8Array, mime: string, prefix: string) => {
    const url = `https://storage.test/${prefix}/${storage.stored.length}-${bytes.length}.png`;
    storage.stored.push({ url, mime, prefix });
    storage.files.set(url, new Uint8Array(bytes));
    return url;
  },
}));

// Every way to a paid model, watched.
const paid = vi.hoisted(() => ({
  getImageProvider: vi.fn(),
  getVideoProvider: vi.fn(),
  getVisionProvider: vi.fn(),
  markCallStarted: vi.fn(),
}));
vi.mock("@/providers/registry", async (original) => {
  const real = await original<typeof import("@/providers/registry")>();
  return {
    ...real,
    getImageProvider: (...args: Parameters<typeof real.getImageProvider>) => {
      paid.getImageProvider(...args);
      return real.getImageProvider(...args);
    },
    getVideoProvider: (...args: Parameters<typeof real.getVideoProvider>) => {
      paid.getVideoProvider(...args);
      return real.getVideoProvider(...args);
    },
    getVisionProvider: (...args: Parameters<typeof real.getVisionProvider>) => {
      paid.getVisionProvider(...args);
      return real.getVisionProvider(...args);
    },
  };
});
vi.mock("@/server/generation-repository", async (original) => {
  const real =
    await original<typeof import("@/server/generation-repository")>();
  return {
    ...real,
    markCallStarted: (...args: Parameters<typeof real.markCallStarted>) => {
      paid.markCallStarted(...args);
      return real.markCallStarted(...args);
    },
  };
});

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const photo = (size: string, colour: string) =>
  new Uint8Array(
    execFileSync("magick", [
      "-size",
      size,
      `xc:${colour}`,
      "-fill",
      "#1450C8",
      "-draw",
      "circle 60,40 60,10",
      "png:-",
    ]),
  );

function pngSize(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
    bitDepth: png[24],
    colourType: png[25],
  };
}

describe.skipIf(!enabled)(
  "a cut-out from queued to done (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const products = await import("@/server/product-repository");
    const { Product } = await import("@/domain/product");
    const { fetchAsset, storeAsset } = await import("@/providers/asset-bytes");
    const { budget } = await import("@/server/generation-repository");
    const repo = await import("@/server/cutout-repository");
    const { createCutoutLoop } = await import("@/server/cutout-worker");
    const { cutOutPhoto } = await import("@/server/cutout/cut-out");
    const { fakeSegmenter } = await import("@/server/cutout/fake");
    const { CutoutFailure } = await import("@/server/cutout/segmenter");

    const run = randomUUID().slice(0, 8);
    let maker = { id: "" };
    let made = 0;

    async function photoProduct(bytes: Uint8Array) {
      const sku = `RUN-${run}-${made++}`;
      const url = `https://storage.test/products/${sku}.png`;
      storage.files.set(url, bytes);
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

    // A loop of this case's own: its segmenter id, the real repository, the
    // real ImageMagick steps, the stand-in's mask.
    function loopFor(
      id: string,
      pickSegmenter?: (standIn: Segmenter) => Promise<Segmenter>,
    ) {
      const segmented = vi.fn((rgb: Uint8Array) => fakeSegmenter.segment(rgb));
      const standIn: Segmenter = { id, segment: segmented };
      const loop = createCutoutLoop({
        segmenter: id,
        leaseSec: 120,
        renewMs: 30_000,
        sweepMs: 20_000,
        timeoutMs: 120_000,
        claimCutouts: repo.claimCutouts,
        renewCutoutLease: repo.renewCutoutLease,
        completeCutout: repo.completeCutout,
        failCutout: repo.failCutout,
        requeueExpiredCutouts: repo.requeueExpiredCutouts,
        fetchAsset,
        storeAsset,
        pickSegmenter: () =>
          pickSegmenter ? pickSegmenter(standIn) : Promise.resolve(standIn),
        cutOutPhoto,
        log: () => {},
      });
      return { loop, segmented };
    }

    const rowOf = (productId: string) =>
      db.photoCutout.findFirstOrThrow({ where: { productId } });

    beforeAll(async () => {
      maker = await db.maker.create({
        data: {
          slug: `cutout-run-${run}`,
          name: "Cut-out run",
          monthlyCapCents: 500,
        },
        select: { id: true },
      });
    });

    beforeEach(() => {
      storage.stored.length = 0;
      storage.fetched.length = 0;
      for (const spy of Object.values(paid)) spy.mockClear();
    });

    afterAll(async () => {
      await db.generationJob.deleteMany({ where: { makerId: maker.id } });
      // A product takes its cut-outs with it.
      await db.product.deleteMany({ where: { makerId: maker.id } });
      await db.maker.delete({ where: { id: maker.id } });
    });

    it("from queued to done: the mask's address is on the row and the mask is the photo's size", async () => {
      const segmenter = `test-${randomUUID().slice(0, 12)}`;
      const product = await photoProduct(photo("120x80", "#C82814"));
      const queued = await repo.queueCutout(maker, product.id, segmenter);
      expect(queued).toMatchObject({ status: "queued", photoUrl: product.url });

      const { loop, segmented } = loopFor(segmenter);
      try {
        // Queueing ran nothing: the photo is cut out only once the loop wakes.
        expect(segmented).not.toHaveBeenCalled();
        expect((await rowOf(product.id)).status).toBe("queued");
        loop.wake();
        await loop.idle();
      } finally {
        loop.stop();
      }

      const row = await rowOf(product.id);
      expect(row).toMatchObject({
        makerId: maker.id,
        status: "done",
        segmenter,
        error: null,
        photoUrl: product.url,
      });
      expect(segmented).toHaveBeenCalledOnce();
      expect(storage.fetched).toEqual([product.url]);
      expect(storage.stored).toEqual([
        { url: row.maskUrl, mime: "image/png", prefix: "masks" },
      ]);
      const mask = storage.files.get(row.maskUrl ?? "");
      if (!mask) throw new Error("no mask in storage");
      expect(pngSize(mask)).toEqual({
        width: 120,
        height: 80,
        bitDepth: 8,
        colourType: 0,
      });
    });

    it("the stored photo's bytes and address are the same before and after", async () => {
      const segmenter = `test-${randomUUID().slice(0, 12)}`;
      const bytes = photo("120x80", "#2E8B57");
      const product = await photoProduct(bytes);
      const before = sha256(storage.files.get(product.url) ?? new Uint8Array());
      expect(before).toBe(sha256(bytes));

      await repo.queueCutout(maker, product.id, segmenter);
      const { loop } = loopFor(segmenter);
      try {
        loop.wake();
        await loop.idle();
      } finally {
        loop.stop();
      }
      expect((await rowOf(product.id)).status).toBe("done");

      expect(sha256(storage.files.get(product.url) ?? new Uint8Array())).toBe(
        before,
      );
      const saved = await products.getProduct(maker, product.id);
      expect(saved?.source).toEqual({ kind: "photo", assetUrl: product.url });
      // The one thing written to storage is the mask, beside the photo, never
      // over it and never a picture composed from the two.
      expect(storage.stored).toHaveLength(1);
      expect(storage.stored[0]).toMatchObject({ prefix: "masks" });
      expect(storage.stored[0].url).not.toBe(product.url);
    });

    it("no provider is asked for, no call is marked, no generation job is written and the month's budget is unchanged", async () => {
      const segmenter = `test-${randomUUID().slice(0, 12)}`;
      const product = await photoProduct(photo("120x80", "#8A6310"));
      const before = await budget(maker.id);

      await repo.queueCutout(maker, product.id, segmenter);
      const { loop } = loopFor(segmenter);
      try {
        loop.wake();
        await loop.idle();
      } finally {
        loop.stop();
      }
      expect((await rowOf(product.id)).status).toBe("done");

      expect(paid.getImageProvider).not.toHaveBeenCalled();
      expect(paid.getVideoProvider).not.toHaveBeenCalled();
      expect(paid.getVisionProvider).not.toHaveBeenCalled();
      expect(paid.markCallStarted).not.toHaveBeenCalled();
      expect(
        await db.generationJob.count({ where: { makerId: maker.id } }),
      ).toBe(0);
      expect(
        await db.generationBatch.count({ where: { makerId: maker.id } }),
      ).toBe(0);
      expect(await budget(maker.id)).toEqual(before);
    });

    it("with the cut-out process stood in, no provider is asked for, no call is marked, no generation job is written and the budget is unchanged", async () => {
      const segmenter = `test-${randomUUID().slice(0, 12)}`;
      const [bad, good] = [
        await photoProduct(photo("120x80", "#C82814")),
        await photoProduct(photo("120x80", "#2E8B57")),
      ];
      await repo.queueCutout(maker, bad.id, segmenter);
      await db.photoCutout.updateMany({
        where: { productId: bad.id },
        data: { createdAt: new Date(Date.now() - 60_000) },
      });
      await repo.queueCutout(maker, good.id, segmenter);
      const before = await budget(maker.id);

      // One cut-out whose process dies for lack of memory, then one that is
      // done: neither moves on to a provider.
      const work = workDir();
      const { createCutoutRunner, childSegmenter } = await runnerModule();
      const children = (["kills-itself", "answers"] as const).map(
        (name, index) =>
          childSegmenter({
            id: segmenter,
            modelPath: `${work.dir}/model-${index}.onnx`,
            runner: createCutoutRunner({
              entry: standIn(name),
              log: () => {},
            }),
            log: () => {},
          }),
      );
      let asked = 0;
      const { loop } = loopFor(
        segmenter,
        async () => children[Math.min(asked++, children.length - 1)],
      );
      try {
        loop.wake();
        await loop.idle();
        expect(started(work.dir)).toHaveLength(2);
      } finally {
        loop.stop();
        endChildren(work.dir);
        work.remove();
      }
      expect(await rowOf(bad.id)).toMatchObject({
        status: "failed",
        error: "memory",
        attempt: 1,
      });
      expect((await rowOf(good.id)).status).toBe("done");

      expect(paid.getImageProvider).not.toHaveBeenCalled();
      expect(paid.getVideoProvider).not.toHaveBeenCalled();
      expect(paid.getVisionProvider).not.toHaveBeenCalled();
      expect(paid.markCallStarted).not.toHaveBeenCalled();
      expect(
        await db.generationJob.count({ where: { makerId: maker.id } }),
      ).toBe(0);
      expect(
        await db.generationBatch.count({ where: { makerId: maker.id } }),
      ).toBe(0);
      expect(await budget(maker.id)).toEqual(before);
    });

    it("with no model file and no network the row fails as could not fetch, and the loop takes the next row", async () => {
      const segmenter = `test-${randomUUID().slice(0, 12)}`;
      const [first, second] = [
        await photoProduct(photo("120x80", "#C82814")),
        await photoProduct(photo("90x150", "#2E8B57")),
      ];
      await repo.queueCutout(maker, first.id, segmenter);
      await db.photoCutout.updateMany({
        where: { productId: first.id },
        data: { createdAt: new Date(Date.now() - 60_000) },
      });
      await repo.queueCutout(maker, second.id, segmenter);
      const before = await budget(maker.id);

      let asked = 0;
      const { loop, segmented } = loopFor(segmenter, async (standIn) => {
        if (asked++ === 0) throw new CutoutFailure("model-unreachable");
        return standIn;
      });
      try {
        loop.wake();
        await loop.idle();
      } finally {
        loop.stop();
      }

      expect(await rowOf(first.id)).toMatchObject({
        status: "failed",
        error: "model-unreachable",
        maskUrl: null,
      });
      const next = await rowOf(second.id);
      expect(next).toMatchObject({ status: "done", error: null });
      expect(
        pngSize(storage.files.get(next.maskUrl ?? "") ?? new Uint8Array(32)),
      ).toMatchObject({ width: 90, height: 150 });
      // It failed once and for all: no retry, no other model, nothing paid.
      expect(segmented).toHaveBeenCalledOnce();
      expect(storage.stored).toHaveLength(1);
      expect(paid.getImageProvider).not.toHaveBeenCalled();
      expect(paid.getVisionProvider).not.toHaveBeenCalled();
      expect(paid.markCallStarted).not.toHaveBeenCalled();
      expect(await budget(maker.id)).toEqual(before);
    });
  },
);
