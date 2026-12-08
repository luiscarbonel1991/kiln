import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { CurrentMaker } from "@/server/maker-repository";

// The shared queue's fairness and its clock, on the throwaway Postgres (see
// project-repository.db.test.ts): a cut-out tried again waits its turn
// behind what other studios queued meanwhile, and one studio holds five
// cut-outs queued or running at most. Every case has studios, products and
// a segmenter id of its own, so nothing else claims or counts its rows; the
// loop is not started from here.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

// Who is signed in, for the action; and the segmenter "this Kiln runs".
const world = vi.hoisted(() => ({
  maker: null as unknown,
  segmenter: "",
  woken: 0,
}));
vi.mock("@/server/session", () => ({
  requireMaker: async () => {
    if (!world.maker) throw new Error("nobody is signed in");
    return world.maker;
  },
  denyWithoutSession: async () => null,
}));
vi.mock("@/server/cutout/mode", async (original) => ({
  ...(await original<typeof import("@/server/cutout/mode")>()),
  cutoutMode: () => "fake",
  currentSegmenterId: () => world.segmenter,
}));
vi.mock("@/server/cutout-worker", async (original) => ({
  ...(await original<typeof import("@/server/cutout-worker")>()),
  ensureCutoutWorker: () => ({
    wake: () => {
      world.woken++;
    },
    stop: () => {},
    idle: async () => {},
  }),
}));

const pause = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!enabled)("the cut-out queue between studios", async () => {
  const { db } = await import("@/lib/db");
  const products = await import("@/server/product-repository");
  const { Product } = await import("@/domain/product");
  const repo = await import("@/server/cutout-repository");

  const run = randomUUID().slice(0, 8);
  const makers: string[] = [];
  let made = 0;

  // A studio of a case's own, so its five are its own five.
  async function studio(label: string): Promise<CurrentMaker> {
    const row = await db.maker.create({
      data: {
        slug: `cutout-queue-${label}-${run}-${makers.length}`,
        name: `Cut-out queue ${label}`,
      },
      select: { id: true, slug: true, name: true },
    });
    makers.push(row.id);
    return {
      ...row,
      member: {
        id: `m-${row.id}`,
        userId: `u-${row.id}`,
        role: "member",
      },
    };
  }

  async function photoProduct(maker: { id: string }) {
    const sku = `QUEUE-${run}-${made++}`;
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
        source: {
          kind: "photo",
          assetUrl: `https://stub.local/products/${sku}.png`,
        },
      }),
    ]);
    return saved.id;
  }

  const ownSegmenter = () => `test-${randomUUID().slice(0, 12)}`;
  const rowOf = (productId: string) =>
    db.photoCutout.findFirst({ where: { productId } });
  const isRow = (result: unknown): result is { id: string; status: string } =>
    typeof result === "object" &&
    result !== null &&
    "id" in result &&
    "status" in result;

  // `count` photo products of a studio, each queued.
  async function queued(maker: { id: string }, segmenter: string, count = 1) {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const productId = await photoProduct(maker);
      const result = await repo.queueCutout(maker, productId, segmenter);
      if (!isRow(result)) {
        throw new Error(`not queued: ${JSON.stringify(result)}`);
      }
      ids.push(productId);
    }
    return ids;
  }

  beforeAll(() => {
    world.segmenter = ownSegmenter();
  });

  beforeEach(() => {
    world.maker = null;
    world.woken = 0;
    world.segmenter = ownSegmenter();
  });

  afterAll(async () => {
    const makerId = { in: makers };
    // A product takes its cut-outs with it.
    await db.product.deleteMany({ where: { makerId } });
    await db.maker.deleteMany({ where: { id: makerId } });
  });

  it("a cut-out tried again is claimed after what another studio queued in between", async () => {
    const segmenter = ownSegmenter();
    const [a, b] = [await studio("a"), await studio("b")];

    // Studio A's cut-out runs and fails.
    const [retried] = await queued(a, segmenter);
    const [first] = await repo.claimCutouts(segmenter, 1, 60);
    expect(first.productId).toBe(retried);
    expect(await repo.failCutout(first.id, first.leaseToken, "crashed")).toBe(
      true,
    );
    await pause();
    // Meanwhile studio B queues one of its own.
    const [waiting] = await queued(b, segmenter);
    await pause();
    // Then A tries again: the same row, at the back of the queue.
    const again = await repo.queueCutout(a, retried, segmenter);
    expect(again).toMatchObject({ id: first.id, status: "queued" });

    const [next] = await repo.claimCutouts(segmenter, 1, 60);
    expect(next.productId).toBe(waiting);
    expect(next.makerId).toBe(b.id);
    const [last] = await repo.claimCutouts(segmenter, 1, 60);
    expect(last.id).toBe(first.id);
    expect(await repo.claimCutouts(segmenter, 1, 60)).toEqual([]);
  });

  it("claimed together, a retried row and a newer one come back in the order they are due", async () => {
    const segmenter = ownSegmenter();
    const [a, b] = [await studio("a"), await studio("b")];
    const [retried] = await queued(a, segmenter);
    const [first] = await repo.claimCutouts(segmenter, 1, 60);
    await repo.failCutout(first.id, first.leaseToken, "timeout");
    await pause();
    const [waiting] = await queued(b, segmenter);
    await pause();
    await repo.queueCutout(a, retried, segmenter);

    const both = await repo.claimCutouts(segmenter, 5, 60);
    expect(both.map((row) => row.productId)).toEqual([waiting, retried]);
  });

  describe("when a cut-out ended, by the database's clock", () => {
    // The server's clock, an hour behind the database's for one call: a
    // row started by the database's clock must not end before it began.
    async function anHourBehind<T>(work: () => Promise<T>): Promise<T> {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 3_600_000 });
      try {
        return await work();
      } finally {
        vi.useRealTimers();
      }
    }

    const databaseNow = async () => {
      const [{ now }] = await db.$queryRaw<
        { now: Date }[]
      >`SELECT now() AS now`;
      return now.getTime();
    };

    it("a cut-out done while the server's clock runs behind did not end before it started", async () => {
      const segmenter = ownSegmenter();
      const a = await studio("a");
      const [productId] = await queued(a, segmenter);
      const [claimed] = await repo.claimCutouts(segmenter, 1, 60);
      const before = await databaseNow();

      expect(
        await anHourBehind(() =>
          repo.completeCutout(
            claimed.id,
            claimed.leaseToken,
            "https://stub.local/masks/clock.png",
          ),
        ),
      ).toBe(true);

      const row = await rowOf(productId);
      expect(row).toMatchObject({ status: "done" });
      const [started, finished] = [
        row?.startedAt?.getTime() ?? Number.NaN,
        row?.finishedAt?.getTime() ?? Number.NaN,
      ];
      expect(finished).toBeGreaterThanOrEqual(started);
      expect(finished).toBeGreaterThanOrEqual(before);
    });

    it("a cut-out failed while the server's clock runs behind did not end before it started", async () => {
      const segmenter = ownSegmenter();
      const a = await studio("a");
      const [productId] = await queued(a, segmenter);
      const [claimed] = await repo.claimCutouts(segmenter, 1, 60);
      const before = await databaseNow();

      expect(
        await anHourBehind(() =>
          repo.failCutout(claimed.id, claimed.leaseToken, "crashed"),
        ),
      ).toBe(true);

      const row = await rowOf(productId);
      expect(row).toMatchObject({ status: "failed", error: "crashed" });
      const [started, finished] = [
        row?.startedAt?.getTime() ?? Number.NaN,
        row?.finishedAt?.getTime() ?? Number.NaN,
      ];
      expect(finished).toBeGreaterThanOrEqual(started);
      expect(finished).toBeGreaterThanOrEqual(before);
    });
  });
});
