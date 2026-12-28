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
import {
  plannedProject,
  settingProduct,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";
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

const CAP = 5;

// Who is signed in, for the action; and the segmenter "this Kiln runs".
const world = vi.hoisted(() => ({
  maker: null as unknown,
  segmenter: "",
  woken: 0,
  refreshed: 0,
}));
vi.mock("next/cache", () => ({
  refresh: () => {
    world.refreshed++;
  },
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
  cutoutMode: () => (world.segmenter ? "fake" : "off"),
  // "" is a Kiln with cut-outs off.
  currentSegmenterId: () => world.segmenter || null,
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
  const { cutOutPhotoAction } = await import("@/app/actions/products");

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

  const as = async <T>(maker: CurrentMaker, work: () => Promise<T>) => {
    world.maker = maker;
    try {
      return await work();
    } finally {
      world.maker = null;
    }
  };

  beforeAll(() => {
    world.segmenter = ownSegmenter();
  });

  beforeEach(() => {
    world.maker = null;
    world.woken = 0;
    world.refreshed = 0;
    world.segmenter = ownSegmenter();
  });

  afterAll(async () => {
    const makerId = { in: makers };
    await db.project.deleteMany({ where: { makerId } });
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

  it("a studio with five cut-outs queued is refused the sixth, and nothing is written for it", async () => {
    const segmenter = ownSegmenter();
    const a = await studio("a");
    await queued(a, segmenter, CAP);

    const sixth = await photoProduct(a);
    const refused = await repo.queueCutout(a, sixth, segmenter);
    expect(isRow(refused)).toBe(false);
    expect(refused).not.toBeNull();
    expect(refused).toHaveProperty("refused");
    // Not the refusal of a product with no photo.
    expect(refused).not.toEqual({ refused: "no-photo" });
    expect(await rowOf(sixth)).toBeNull();
    expect(
      await db.photoCutout.count({
        where: { makerId: a.id, status: { in: ["queued", "running"] } },
      }),
    ).toBe(CAP);
  });

  it("running cut-outs count with the queued ones", async () => {
    const segmenter = ownSegmenter();
    const a = await studio("a");
    await queued(a, segmenter, CAP);
    expect(await repo.claimCutouts(segmenter, 2, 60)).toHaveLength(2);

    const sixth = await photoProduct(a);
    expect(isRow(await repo.queueCutout(a, sixth, segmenter))).toBe(false);
    expect(await rowOf(sixth)).toBeNull();
  });

  it("trying a failed cut-out again is refused the same way while the studio holds five, and the row stays failed", async () => {
    const segmenter = ownSegmenter();
    const a = await studio("a");
    // One that failed earlier.
    const [failed] = await queued(a, segmenter);
    const [claimed] = await repo.claimCutouts(segmenter, 1, 60);
    await repo.failCutout(claimed.id, claimed.leaseToken, "memory");
    await queued(a, segmenter, CAP);

    const refused = await repo.queueCutout(a, failed, segmenter);
    expect(isRow(refused)).toBe(false);
    expect(refused).toHaveProperty("refused");
    expect(await rowOf(failed)).toMatchObject({
      id: claimed.id,
      status: "failed",
      error: "memory",
    });
  });

  it("a cut-out already waiting is still answered as it is: a second click is no sixth", async () => {
    const segmenter = ownSegmenter();
    const a = await studio("a");
    const ids = await queued(a, segmenter, CAP);
    const same = await repo.queueCutout(a, ids[0], segmenter);
    expect(same).toMatchObject({ productId: ids[0], status: "queued" });
  });

  it("done and failed cut-outs do not count: once one has ended, the next is taken", async () => {
    const segmenter = ownSegmenter();
    const a = await studio("a");
    await queued(a, segmenter, CAP);
    const sixth = await photoProduct(a);
    expect(isRow(await repo.queueCutout(a, sixth, segmenter))).toBe(false);

    // One is done, one has failed: three are left waiting.
    const [one, two] = await repo.claimCutouts(segmenter, 2, 60);
    await repo.completeCutout(
      one.id,
      one.leaseToken,
      "https://stub.local/masks/done.png",
    );
    await repo.failCutout(two.id, two.leaseToken, "crashed");

    expect(await repo.queueCutout(a, sixth, segmenter)).toMatchObject({
      productId: sixth,
      status: "queued",
    });
    // A studio's history never fills its five.
    const seventh = await photoProduct(a);
    expect(isRow(await repo.queueCutout(a, seventh, segmenter))).toBe(true);
  });

  it("one studio's five are not another studio's: the other queues as before", async () => {
    const segmenter = ownSegmenter();
    const [a, b] = [await studio("a"), await studio("b")];
    await queued(a, segmenter, CAP);

    const theirs = await photoProduct(b);
    expect(await repo.queueCutout(b, theirs, segmenter)).toMatchObject({
      productId: theirs,
      status: "queued",
    });
    // And B's own do not count against A either way.
    await queued(b, segmenter, CAP - 1);
    expect(
      await db.photoCutout.count({
        where: { makerId: b.id, status: "queued" },
      }),
    ).toBe(CAP);
    const more = await photoProduct(a);
    expect(isRow(await repo.queueCutout(a, more, segmenter))).toBe(false);
  });

  it("the person who asks for a sixth reads a sentence that names the wait, never a raw error", async () => {
    const a = await studio("a");
    const b = await studio("b");
    await queued(a, world.segmenter, CAP);
    const sixth = await photoProduct(a);

    const answer = await as(a, () => cutOutPhotoAction(sixth));
    expect(answer).toHaveProperty("error");
    const said = (answer as { error: string }).error;
    // A sentence in the maker's terms: how many, and that waiting ends it.
    expect(said.trim().split(/\s+/).length).toBeGreaterThan(5);
    expect(said).toMatch(/[.!]$/);
    expect(said).toMatch(/\b(5|five)\b/i);
    expect(said).toMatch(/wait|finish|done|before/i);
    expect(said).not.toMatch(
      /refused|error|exception|undefined|null|P20\d\d|prisma|queue[A-Z]|[{}[\]]/i,
    );
    // Nor the words of another refusal.
    expect(said).not.toBe("This product has no photo to cut out.");
    expect(said).not.toBe("That product no longer exists.");
    expect(await rowOf(sixth)).toBeNull();
    // Nothing was queued, so the loop was not woken.
    expect(world.woken).toBe(0);

    // Another studio on the same Kiln asks and is taken.
    const theirs = await photoProduct(b);
    expect(await as(b, () => cutOutPhotoAction(theirs))).toMatchObject({
      state: "queued",
    });
    expect(world.woken).toBe(1);
  });

  // The same cut-out, asked for on a frame of a project.
  describe("asked for from a frame", () => {
    const HERO = { destinationId: "etsy", slotKey: "hero" };
    let cutOutFrameAction: (
      input: unknown,
    ) => Promise<{ ok: true } | { error: string }>;
    beforeAll(async () => {
      ({ cutOutFrameAction } = await import("@/app/actions/frame-cutout"));
    }, 30_000);
    const ask = (maker: CurrentMaker, input: Record<string, unknown>) =>
      as(maker, () => cutOutFrameAction(input));
    const planned = async (
      maker: CurrentMaker,
      source?: Record<string, unknown>,
    ) => {
      const one = {
        makerId: maker.id,
        as: () => maker,
      } as unknown as Studio;
      const sku = `QUEUE-F-${run}-${made++}`;
      const photoUrl = `https://stub.local/products/${sku}.png`;
      const product = await settingProduct(one, sku, {
        source: source ?? { kind: "photo", assetUrl: photoUrl },
      });
      return {
        productId: product.id,
        photoUrl,
        projectId: await plannedProject(one, product),
      };
    };
    const rowsOf = (productId: string) =>
      db.photoCutout.findMany({ where: { productId } });
    // Refused, with nothing written and nobody woken.
    const refused = async (
      maker: CurrentMaker,
      input: Record<string, unknown>,
      productId: string,
    ): Promise<string> => {
      const answer = await ask(maker, input);
      expect(answer).toEqual({ error: expect.any(String) });
      expect(await rowsOf(productId)).toEqual([]);
      expect(world.woken).toBe(0);
      return (answer as { error: string }).error;
    };

    it.each([
      ["an owner", "owner"],
      ["a member", "member"],
    ] as const)(
      "%s asks: it queues the same cut-out as the product's page, and wakes the loop",
      async (_person, role) => {
        const who = await studio("frame");
        const maker = { ...who, member: { ...who.member, role } };
        const { productId, photoUrl, projectId } = await planned(
          maker as CurrentMaker,
        );
        expect(
          await ask(maker as CurrentMaker, { projectId, ...HERO }),
        ).toEqual({ ok: true });
        const rows = await rowsOf(productId);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          makerId: maker.id,
          photoUrl,
          segmenter: world.segmenter,
          status: "queued",
        });
        expect(world.woken).toBe(1);
        expect(world.refreshed).toBe(1);
        // Asked for on the page now, it is that one.
        expect(
          await as(maker as CurrentMaker, () => cutOutPhotoAction(productId)),
        ).toMatchObject({ state: "queued", photoUrl });
        expect(await rowsOf(productId)).toEqual(rows);
      },
    );

    it("two clicks queue one", async () => {
      const maker = await studio("frame");
      const { productId, projectId } = await planned(maker);
      const answers = await as(maker, () =>
        Promise.all(
          [HERO, { destinationId: "etsy", slotKey: "in-use" }].map((frame) =>
            cutOutFrameAction({ projectId, ...frame }),
          ),
        ),
      );
      expect(answers).toEqual([{ ok: true }, { ok: true }]);
      expect(await rowsOf(productId)).toHaveLength(1);
    });

    it("with five waiting it is refused in the studio's words", async () => {
      const maker = await studio("frame");
      const { productId, projectId } = await planned(maker);
      await queued(maker, world.segmenter, CAP);
      expect(await refused(maker, { projectId, ...HERO }, productId)).toBe(
        "Five of your studio's cut-outs are already waiting. Try again when one is done.",
      );
    });

    it("one that failed starts again, and one that is done answers with no address of its mask", async () => {
      const maker = await studio("frame");
      const { productId, projectId } = await planned(maker);
      await ask(maker, { projectId, ...HERO });
      const [first] = await repo.claimCutouts(world.segmenter, 1, 60);
      await repo.failCutout(first.id, first.leaseToken, "timeout");
      expect(await ask(maker, { projectId, ...HERO })).toEqual({ ok: true });
      expect(await rowsOf(productId)).toMatchObject([
        { id: first.id, status: "queued", error: null },
      ]);
      const [again] = await repo.claimCutouts(world.segmenter, 1, 60);
      await repo.completeCutout(
        again.id,
        again.leaseToken,
        "https://stub.local/masks/frame.png",
      );
      expect(await ask(maker, { projectId, ...HERO })).toEqual({ ok: true });
      expect(await rowsOf(productId)).toMatchObject([
        { id: first.id, status: "done" },
      ]);
    });

    it("another studio's project is not found, as one that does not exist", async () => {
      const [a, b] = [await studio("frame"), await studio("other")];
      const { productId, projectId } = await planned(a);
      const said = await refused(b, { projectId, ...HERO }, productId);
      expect(said).toBe(
        await refused(b, { projectId: "no-such-project", ...HERO }, productId),
      );
      expect(said).not.toMatch(/P20\d\d|prisma|undefined|null/i);
      expect(await db.photoCutout.count({ where: { makerId: b.id } })).toBe(0);
      expect(await ask(a, { projectId, ...HERO })).toEqual({ ok: true });
    });

    it("a frame that is not set in a place, or that the project does not have, asks for none", async () => {
      const maker = await studio("frame");
      const { productId, projectId } = await planned(maker);
      for (const slotKey of ["detail", "gift", "colours", "no-such-frame"]) {
        await refused(
          maker,
          { projectId, destinationId: "etsy", slotKey },
          productId,
        );
      }
    });

    it("a product with no photo, a project with no product and a Kiln with cut-outs off are refused with why", async () => {
      const maker = await studio("frame");
      const drawn = await planned(maker, { kind: "form" });
      expect(
        await refused(
          maker,
          { projectId: drawn.projectId, ...HERO },
          drawn.productId,
        ),
      ).toBe("This product has no photo to cut out.");

      const { productId, projectId } = await planned(maker);
      world.segmenter = "";
      expect(await refused(maker, { projectId, ...HERO }, productId)).toBe(
        "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.",
      );
      world.segmenter = ownSegmenter();
      await db.projectProduct.deleteMany({ where: { projectId } });
      await refused(maker, { projectId, ...HERO }, productId);
    });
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
