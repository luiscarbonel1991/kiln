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

// Two studios on one database (the throwaway Postgres: see
// isolation.db.test.ts), each with a photo product and its cut-out. Neither
// reads, asks for or deletes the other's, through the functions, the Server
// Action or the poll. The rows are written done, so no loop has anything to
// claim; and the loop is not started from here.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

// Who is signed in, for the action and the route.
const acting = vi.hoisted(() => ({ maker: null as unknown }));
vi.mock("@/server/session", () => ({
  requireMaker: async () => {
    if (!acting.maker) throw new Error("nobody is signed in");
    return acting.maker;
  },
  denyWithoutSession: async () => null,
}));
const woken = vi.hoisted(() => ({ times: 0 }));
vi.mock("@/server/cutout-worker", async (original) => ({
  ...(await original<typeof import("@/server/cutout-worker")>()),
  ensureCutoutWorker: () => ({
    wake: () => {
      woken.times++;
    },
    stop: () => {},
    idle: async () => {},
  }),
}));

interface Studio {
  maker: CurrentMaker;
  productId: string;
  typedProductId: string;
  photoUrl: string;
  maskUrl: string;
  cutoutId: string;
}

describe.skipIf(!enabled)("two studios' cut-outs on one database", async () => {
  const { db } = await import("@/lib/db");
  const products = await import("@/server/product-repository");
  const { Product } = await import("@/domain/product");
  const repo = await import("@/server/cutout-repository");
  const { productCutout } = await import("@/server/cutout-view");
  const { currentSegmenterId } = await import("@/server/cutout/mode");
  const { cutOutPhotoAction, deleteProductAction } = await import(
    "@/app/actions/products"
  );
  const route = await import("@/app/api/products/[id]/cutout/route");

  const makers: string[] = [];
  const organizations: string[] = [];
  const users: string[] = [];
  let a: Studio;
  let b: Studio;

  async function openStudio(label: "a" | "b"): Promise<Studio> {
    const run = randomUUID();
    const userId = randomUUID();
    await db.user.create({
      data: {
        id: userId,
        name: `Owner ${label}`,
        email: `${userId}@kiln.test`,
      },
    });
    users.push(userId);
    const organizationId = randomUUID();
    await db.organization.create({
      data: {
        id: organizationId,
        name: `Studio ${label} ${run}`,
        slug: `cut-${label}-${run}`,
        createdAt: new Date(),
      },
    });
    organizations.push(organizationId);
    const row = await db.maker.create({
      data: {
        slug: `cut-${label}-${run}`,
        name: `Studio ${label}`,
        organizationId,
      },
      select: { id: true, slug: true, name: true },
    });
    makers.push(row.id);
    const memberId = randomUUID();
    await db.member.create({
      data: {
        id: memberId,
        organizationId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const maker: CurrentMaker = {
      ...row,
      member: { id: memberId, userId, role: "owner" },
    };

    const item = (sku: string, source: unknown) =>
      Product.parse({
        id: `pkg:${sku}`,
        sku,
        name: `Studio ${label} item`,
        family: "Kitchen",
        dimensions: { w: 4, h: 4, unit: "in" },
        shape: "round",
        material: "cork",
        treatment: "engraved",
        colours: [{ key: "cork", name: "Cork", face: "#C9A27A" }],
        defaultColour: "cork",
        typography: { family: "Fraunces" },
        source,
      });
    const photoUrl = `https://stub.local/products/${run}.png`;
    const maskUrl = `https://stub.local/masks/${run}.png`;
    const [photo, typed] = await products.upsertProducts(maker, [
      item(`CUT-${label}-${run}`, { kind: "photo", assetUrl: photoUrl }),
      item(`CUT-${label}-${run}-typed`, { kind: "form" }),
    ]);
    const segmenter = currentSegmenterId();
    if (!segmenter) throw new Error("the tests run the stand-in");
    const cutout = await db.photoCutout.create({
      data: {
        makerId: maker.id,
        productId: photo.id,
        photoUrl,
        maskUrl,
        status: "done",
        segmenter,
        finishedAt: new Date(),
      },
      select: { id: true },
    });
    return {
      maker,
      productId: photo.id,
      typedProductId: typed.id,
      photoUrl,
      maskUrl,
      cutoutId: cutout.id,
    };
  }

  const as = async <T>(studio: Studio, work: () => Promise<T>): Promise<T> => {
    acting.maker = studio.maker;
    try {
      return await work();
    } finally {
      acting.maker = null;
    }
  };

  const poll = (studio: Studio, id: string) =>
    as(studio, async () => {
      const response = await route.GET(
        new Request(`http://localhost/api/products/${id}/cutout`),
        { params: Promise.resolve({ id }) },
      );
      return { status: response.status, body: await response.json() };
    });

  // Everything the database holds of a studio's cut-outs, to compare whole.
  const rowsOf = (studio: Studio) =>
    db.photoCutout.findMany({
      where: { makerId: studio.maker.id },
      orderBy: { id: "asc" },
    });

  beforeAll(async () => {
    a = await openStudio("a");
    b = await openStudio("b");
  });

  beforeEach(() => {
    woken.times = 0;
    acting.maker = null;
  });

  afterAll(async () => {
    const makerId = { in: makers };
    // A product takes its cut-outs with it.
    await db.product.deleteMany({ where: { makerId } });
    await db.maker.deleteMany({ where: { id: makerId } });
    await db.organization.deleteMany({ where: { id: { in: organizations } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
  });

  it("each studio has a cut-out of its own, and sees it", async () => {
    for (const studio of [a, b]) {
      expect(await rowsOf(studio)).toMatchObject([
        { id: studio.cutoutId, productId: studio.productId, status: "done" },
      ]);
      const view = await productCutout(studio.maker, studio.productId);
      expect(view).toMatchObject({
        photoUrl: studio.photoUrl,
        state: "done",
        maskUrl: studio.maskUrl,
      });
      expect(await poll(studio, studio.productId)).toEqual({
        status: 200,
        body: view,
      });
      expect(
        await repo.cutoutOf(studio.maker, studio.productId, studio.photoUrl),
      ).toMatchObject({ id: studio.cutoutId });
    }
    expect(a.maskUrl).not.toBe(b.maskUrl);
  });

  it("a cut-out, by the other studio's product id, answers as for an id nobody has", async () => {
    for (const [mine, theirs] of [
      [a, b],
      [b, a],
    ]) {
      // The view the page is handed.
      expect(await productCutout(mine.maker, theirs.productId)).toBeNull();
      expect(await productCutout(mine.maker, "nobody-has-this")).toBeNull();
      expect(
        await repo.cutoutOf(mine.maker, theirs.productId, theirs.photoUrl),
      ).toBeNull();

      // The poll.
      const unknown = await poll(mine, "nobody-has-this");
      const other = await poll(mine, theirs.productId);
      expect(unknown.status).toBe(404);
      expect(other).toEqual(unknown);
      expect(JSON.stringify(other)).not.toContain(theirs.maskUrl);
      expect(JSON.stringify(other)).not.toContain(theirs.photoUrl);

      // The action.
      const noSuch = await as(mine, () => cutOutPhotoAction("nobody-has-this"));
      const asked = await as(mine, () => cutOutPhotoAction(theirs.productId));
      expect(noSuch).toEqual({ error: "That product no longer exists." });
      expect(asked).toEqual(noSuch);
    }
  });

  it("why a studio's cut-out failed is not the other studio's to read", async () => {
    for (const code of ["memory", "crashed"]) {
      // Studio A's cut-out died with its process; put back as it was after.
      await db.photoCutout.updateMany({
        where: { id: a.cutoutId, makerId: a.maker.id },
        data: { status: "failed", error: code, maskUrl: null },
      });
      try {
        // Its own people read the code, on the page and through the poll.
        const own = await productCutout(a.maker, a.productId);
        expect(own).toMatchObject({ state: "failed", reason: code });
        expect(await poll(a, a.productId)).toEqual({ status: 200, body: own });

        // The other studio reads nothing: as for an id nobody has.
        expect(await productCutout(b.maker, a.productId)).toBeNull();
        const unknown = await poll(b, "nobody-has-this");
        const other = await poll(b, a.productId);
        expect(other).toEqual(unknown);
        expect(other.status).toBe(404);
        expect(JSON.stringify(other)).not.toContain(code);
        expect(
          await repo.cutoutOf(b.maker, a.productId, a.photoUrl),
        ).toBeNull();
        // Nor does its Try again reach the row.
        expect(await as(b, () => cutOutPhotoAction(a.productId))).toEqual({
          error: "That product no longer exists.",
        });
        expect(await rowsOf(a)).toMatchObject([
          { id: a.cutoutId, status: "failed", error: code },
        ]);
        // Its own studio's cut-out is as it was.
        expect(await productCutout(b.maker, b.productId)).toMatchObject({
          state: "done",
          reason: null,
        });
      } finally {
        await db.photoCutout.updateMany({
          where: { id: a.cutoutId, makerId: a.maker.id },
          data: { status: "done", error: null, maskUrl: a.maskUrl },
        });
      }
    }
    expect(woken.times).toBe(0);
  });

  it("asking for a cut-out with the other studio's product id writes nothing", async () => {
    const before = { a: await rowsOf(a), b: await rowsOf(b) };

    await as(b, () => cutOutPhotoAction(a.productId));
    await as(b, () => cutOutPhotoAction(a.typedProductId));
    const segmenter = currentSegmenterId() ?? "";
    expect(await repo.queueCutout(b.maker, a.productId, segmenter)).toBeNull();
    // Nor under a segmenter that would requeue a done row.
    expect(
      await repo.queueCutout(b.maker, a.productId, `test-${randomUUID()}`),
    ).toBeNull();

    expect(await rowsOf(a)).toEqual(before.a);
    expect(await rowsOf(b)).toEqual(before.b);
    expect(
      await db.photoCutout.count({
        where: { productId: { in: [a.productId, a.typedProductId] } },
      }),
    ).toBe(1);
    // Nothing was queued, so the loop was not woken.
    expect(woken.times).toBe(0);
  });

  it("a studio's own product with no photo is refused in its words, and its own cut-out is returned as it is", async () => {
    expect(await as(a, () => cutOutPhotoAction(a.typedProductId))).toEqual({
      error: "This product has no photo to cut out.",
    });
    const before = await rowsOf(a);
    expect(await as(a, () => cutOutPhotoAction(a.productId))).toMatchObject({
      state: "done",
      maskUrl: a.maskUrl,
    });
    expect(await rowsOf(a)).toEqual(before);
  });

  it("deleting a studio's product deletes its cut-outs and leaves the other's", async () => {
    // The other studio cannot delete it, and its cut-outs stay.
    const refused = await as(b, () => deleteProductAction(a.productId));
    expect(refused).toHaveProperty("error");
    expect(await rowsOf(a)).toHaveLength(1);

    const theirs = await rowsOf(b);
    expect(await as(a, () => deleteProductAction(a.productId))).toEqual({
      deleted: true,
    });
    expect(
      await db.photoCutout.count({ where: { productId: a.productId } }),
    ).toBe(0);
    expect(await rowsOf(a)).toEqual([]);
    expect(await rowsOf(b)).toEqual(theirs);
    expect(await productCutout(a.maker, a.productId)).toBeNull();
    expect((await poll(a, a.productId)).status).toBe(404);
  });
});
