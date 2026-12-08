import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Integration test against a real, throwaway Postgres (see
// project-repository.db.test.ts for the setup). Two studios of its own, each
// with its own products; every claim is by a segmenter id made here, so no
// other file's loop or claim ever takes these rows, and none is left queued
// under a segmenter a real Kiln runs.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

describe.skipIf(!enabled)("a product photo's cut-outs (database)", async () => {
  const { db } = await import("@/lib/db");
  const products = await import("@/server/product-repository");
  const { Product } = await import("@/domain/product");

  const run = randomUUID().slice(0, 8);
  const makers: string[] = [];
  let a = { id: "" };
  let b = { id: "" };

  const segmenterOfItsOwn = () => `test-${randomUUID().slice(0, 12)}`;
  const photoAt = (name: string) =>
    `https://stub.local/products/${run}-${name}.png`;

  let made = 0;
  async function product(
    maker: { id: string },
    source: { kind: "photo"; assetUrl: string } | { kind: "form" } = {
      kind: "photo",
      assetUrl: photoAt(`p${made}`),
    },
    sku = `CUT-${run}-${made++}`,
  ) {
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
        source,
      }),
    ]);
    return { id: saved.id, sku, source };
  }

  const rowsOf = (productId: string) =>
    db.photoCutout.findMany({
      where: { productId },
      orderBy: { createdAt: "asc" },
    });

  beforeAll(async () => {
    for (const label of ["a", "b"]) {
      const maker = await db.maker.create({
        data: { slug: `cutout-${label}-${run}`, name: `Cut-out ${label}` },
        select: { id: true },
      });
      makers.push(maker.id);
    }
    a = { id: makers[0] };
    b = { id: makers[1] };
  });

  afterAll(async () => {
    const makerId = { in: makers };
    // A product takes its cut-outs with it.
    await db.product.deleteMany({ where: { makerId } });
    await db.maker.deleteMany({ where: { id: makerId } });
  });

  describe("the table", () => {
    const row = (productId: string, photoUrl: string) => ({
      makerId: a.id,
      productId,
      photoUrl,
      status: "done",
      segmenter: segmenterOfItsOwn(),
    });

    it("a second cut-out of the same product and photo is refused by the database", async () => {
      const p = await product(a);
      const url = photoAt("same");
      await db.photoCutout.create({ data: row(p.id, url) });
      await expect(
        db.photoCutout.create({ data: row(p.id, url) }),
      ).rejects.toMatchObject({ code: "P2002" });
      expect(await rowsOf(p.id)).toHaveLength(1);
    });

    it("the same photo on two products is two cut-outs", async () => {
      const [one, two] = [await product(a), await product(a)];
      const url = photoAt("shared");
      await db.photoCutout.create({ data: row(one.id, url) });
      await db.photoCutout.create({ data: row(two.id, url) });
      expect(await rowsOf(one.id)).toHaveLength(1);
      expect(await rowsOf(two.id)).toHaveLength(1);
    });

    it("a new row starts with no mask, no error, no lease and no attempt", async () => {
      const p = await product(a);
      const created = await db.photoCutout.create({
        data: row(p.id, photoAt("fresh")),
      });
      expect(created).toMatchObject({
        maskUrl: null,
        error: null,
        attempt: 0,
        leaseUntil: null,
        leaseToken: null,
        startedAt: null,
        finishedAt: null,
      });
      expect(created.createdAt).toBeInstanceOf(Date);
    });

    it("deleting a product deletes its cut-outs", async () => {
      const [gone, kept] = [await product(a), await product(a)];
      await db.photoCutout.create({ data: row(gone.id, photoAt("g1")) });
      await db.photoCutout.create({ data: row(gone.id, photoAt("g2")) });
      await db.photoCutout.create({ data: row(kept.id, photoAt("k1")) });
      await db.product.delete({ where: { id: gone.id } });
      expect(await rowsOf(gone.id)).toEqual([]);
      expect(await rowsOf(kept.id)).toHaveLength(1);
    });
  });
});
