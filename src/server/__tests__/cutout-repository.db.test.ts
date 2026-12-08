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
  // The table's own cases need no repository: it is loaded for the others.
  let repo: typeof import("@/server/cutout-repository");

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

  async function queue(
    maker: { id: string },
    productId: string,
    segmenter: string,
  ) {
    const result = await repo.queueCutout(maker, productId, segmenter);
    if (!result || "refused" in result) {
      throw new Error(`not queued: ${JSON.stringify(result)}`);
    }
    return result;
  }

  // Claims everything queued under a segmenter of this file, so nothing of
  // it waits for a loop.
  const claimAll = (segmenter: string) => repo.claimCutouts(segmenter, 20, 60);

  const expire = (id: string) =>
    db.photoCutout.update({
      where: { id },
      data: { leaseUntil: new Date(Date.now() - 60_000) },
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

  describe("queueing", () => {
    beforeAll(async () => {
      repo = await import("@/server/cutout-repository");
    });

    it("queueing writes one queued row with the product's stored photo, never a URL from the caller", async () => {
      const segmenter = segmenterOfItsOwn();
      const p = await product(a, {
        kind: "photo",
        assetUrl: photoAt("stored"),
      });
      const result = await queue(a, p.id, segmenter);

      const rows = await rowsOf(p.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: result.id,
        makerId: a.id,
        productId: p.id,
        photoUrl: photoAt("stored"),
        status: "queued",
        segmenter,
        maskUrl: null,
        error: null,
        attempt: 0,
        leaseToken: null,
      });
      await claimAll(segmenter);
    });

    it("a product with no photo is refused and nothing is written", async () => {
      const typed = await product(a, { kind: "form" });
      expect(await repo.queueCutout(a, typed.id, segmenterOfItsOwn())).toEqual({
        refused: "no-photo",
      });
      expect(await rowsOf(typed.id)).toEqual([]);
    });

    it("an unknown id and another studio's id answer the same, and nothing is written", async () => {
      const segmenter = segmenterOfItsOwn();
      const url = photoAt("theirs");
      const theirs = await product(a, { kind: "photo", assetUrl: url });
      const unknown = await repo.queueCutout(b, "nobody-has-this", segmenter);
      const other = await repo.queueCutout(b, theirs.id, segmenter);
      expect(unknown).toBeNull();
      expect(other).toEqual(unknown);
      expect(await rowsOf(theirs.id)).toEqual([]);
      expect(
        await db.photoCutout.count({ where: { makerId: b.id, segmenter } }),
      ).toBe(0);

      // Nor does the other studio read or requeue a row that is there.
      const own = await queue(a, theirs.id, segmenter);
      expect(await repo.queueCutout(b, theirs.id, segmenter)).toBeNull();
      expect(await repo.cutoutOf(b, theirs.id, url)).toBeNull();
      expect(await repo.cutoutOf(a, theirs.id, url)).toMatchObject({
        id: own.id,
      });
      const [claimed] = await claimAll(segmenter);
      await repo.failCutout(claimed.id, claimed.leaseToken, "photo");
      expect(await repo.queueCutout(b, theirs.id, segmenter)).toBeNull();
      expect(await rowsOf(theirs.id)).toMatchObject([
        { id: own.id, makerId: a.id, status: "failed", error: "photo" },
      ]);
    });

    it("a second click while one is queued or running returns that one", async () => {
      const segmenter = segmenterOfItsOwn();
      const p = await product(a);
      const first = await queue(a, p.id, segmenter);
      const second = await queue(a, p.id, segmenter);
      expect(second.id).toBe(first.id);
      expect(second.status).toBe("queued");

      // Two clicks at once: one row, and neither click fails.
      const q = await product(a);
      const both = await Promise.all([
        queue(a, q.id, segmenter),
        queue(a, q.id, segmenter),
      ]);
      expect(both[0].id).toBe(both[1].id);
      expect(await rowsOf(q.id)).toHaveLength(1);

      const claimed = await claimAll(segmenter);
      expect(claimed.map((c) => c.id).sort()).toEqual(
        [first.id, both[0].id].sort(),
      );
      const running = await queue(a, p.id, segmenter);
      expect(running).toMatchObject({ id: first.id, status: "running" });
      // The click did not take the lease away from the loop.
      const mine = claimed.find((c) => c.id === first.id);
      expect((await rowsOf(p.id))[0].leaseToken).toBe(mine?.leaseToken);
      expect(await rowsOf(p.id)).toHaveLength(1);
    });

    it("trying again after a failure requeues the same row", async () => {
      const segmenter = segmenterOfItsOwn();
      const p = await product(a);
      const first = await queue(a, p.id, segmenter);
      const [claimed] = await claimAll(segmenter);
      expect(
        await repo.failCutout(claimed.id, claimed.leaseToken, "timeout"),
      ).toBe(true);
      expect((await rowsOf(p.id))[0]).toMatchObject({
        status: "failed",
        error: "timeout",
      });

      const again = await queue(a, p.id, segmenter);
      expect(again.id).toBe(first.id);
      const rows = await rowsOf(p.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: first.id,
        status: "queued",
        error: null,
        maskUrl: null,
        attempt: 0,
        leaseToken: null,
        leaseUntil: null,
      });
      await claimAll(segmenter);
    });

    it("a cut-out that is done stays done", async () => {
      const segmenter = segmenterOfItsOwn();
      const p = await product(a);
      const first = await queue(a, p.id, segmenter);
      const [claimed] = await claimAll(segmenter);
      await repo.completeCutout(
        claimed.id,
        claimed.leaseToken,
        "https://stub.local/masks/done.png",
      );

      const again = await queue(a, p.id, segmenter);
      expect(again).toMatchObject({ id: first.id, status: "done" });
      expect(await rowsOf(p.id)).toMatchObject([
        {
          id: first.id,
          status: "done",
          maskUrl: "https://stub.local/masks/done.png",
        },
      ]);
      expect(await claimAll(segmenter)).toEqual([]);
    });

    it("a row done by another segmenter is requeued for the one this Kiln runs", async () => {
      const [standIn, real] = [segmenterOfItsOwn(), segmenterOfItsOwn()];
      const p = await product(a);
      const first = await queue(a, p.id, standIn);
      const [claimed] = await claimAll(standIn);
      await repo.completeCutout(
        claimed.id,
        claimed.leaseToken,
        "https://stub.local/masks/stand-in.png",
      );

      const again = await queue(a, p.id, real);
      expect(again.id).toBe(first.id);
      const rows = await rowsOf(p.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: first.id,
        status: "queued",
        segmenter: real,
        maskUrl: null,
        error: null,
        attempt: 0,
        leaseToken: null,
      });
      // It is the new segmenter's to claim, not the old one's.
      expect(await claimAll(standIn)).toEqual([]);
      expect((await claimAll(real)).map((c) => c.id)).toEqual([first.id]);
    });

    it("a replaced photo gets a row of its own, and the old photo's row is not the product's cut-out", async () => {
      const segmenter = segmenterOfItsOwn();
      const p = await product(a, { kind: "photo", assetUrl: photoAt("old") });
      const old = await queue(a, p.id, segmenter);
      const [claimed] = await claimAll(segmenter);
      await repo.completeCutout(
        claimed.id,
        claimed.leaseToken,
        "https://stub.local/masks/old.png",
      );

      // The maker saves another photo on the same product.
      const saved = await product(
        a,
        { kind: "photo", assetUrl: photoAt("new") },
        p.sku,
      );
      expect(saved.id).toBe(p.id);
      expect(await repo.cutoutOf(a, p.id, photoAt("new"))).toBeNull();

      const fresh = await queue(a, p.id, segmenter);
      expect(fresh.id).not.toBe(old.id);
      expect(await repo.cutoutOf(a, p.id, photoAt("new"))).toMatchObject({
        id: fresh.id,
        photoUrl: photoAt("new"),
        status: "queued",
        maskUrl: null,
      });
      // The old photo's row is kept as it was, under its own photo.
      expect(await repo.cutoutOf(a, p.id, photoAt("old"))).toMatchObject({
        id: old.id,
        status: "done",
        maskUrl: "https://stub.local/masks/old.png",
      });
      expect(await rowsOf(p.id)).toHaveLength(2);
      await claimAll(segmenter);
    });
  });

  describe("the loop's side", () => {
    beforeAll(async () => {
      repo = await import("@/server/cutout-repository");
    });

    it("a claim takes the oldest queued row of its segmenter and no other segmenter's", async () => {
      const [mine, other] = [segmenterOfItsOwn(), segmenterOfItsOwn()];
      const [p1, p2, p3] = [
        await product(a),
        await product(b, { kind: "photo", assetUrl: photoAt("oldest") }),
        await product(a),
      ];
      const newer = await queue(a, p1.id, mine);
      const older = await queue(b, p2.id, mine);
      const theirs = await queue(a, p3.id, other);
      await db.photoCutout.update({
        where: { id: older.id },
        data: { createdAt: new Date(Date.now() - 3_600_000) },
      });

      const first = await repo.claimCutouts(mine, 1, 60);
      expect(first).toHaveLength(1);
      expect(first[0]).toMatchObject({
        id: older.id,
        makerId: b.id,
        productId: p2.id,
        photoUrl: photoAt("oldest"),
      });
      expect(first[0].leaseToken).toEqual(expect.any(String));
      const claimedRow = (await rowsOf(p2.id))[0];
      expect(claimedRow).toMatchObject({
        status: "running",
        leaseToken: first[0].leaseToken,
        attempt: 1,
      });
      expect(claimedRow.startedAt).toBeInstanceOf(Date);
      expect(claimedRow.leaseUntil?.getTime()).toBeGreaterThan(Date.now());

      const rest = await repo.claimCutouts(mine, 10, 60);
      expect(rest.map((c) => c.id)).toEqual([newer.id]);
      expect(await repo.claimCutouts(mine, 10, 60)).toEqual([]);
      expect((await rowsOf(p3.id))[0]).toMatchObject({
        id: theirs.id,
        status: "queued",
      });
      await claimAll(other);
    });

    it("two claims at once never take the same row", async () => {
      const segmenter = segmenterOfItsOwn();
      const ids: string[] = [];
      for (let i = 0; i < 4; i++) {
        ids.push((await queue(a, (await product(a)).id, segmenter)).id);
      }
      const [one, two] = await Promise.all([
        repo.claimCutouts(segmenter, 4, 60),
        repo.claimCutouts(segmenter, 4, 60),
      ]);
      const taken = [...one, ...two].map((c) => c.id);
      expect(new Set(taken).size).toBe(taken.length);
      expect(taken.sort()).toEqual([...ids].sort());
    });

    it("a lost lease cannot renew, complete or fail", async () => {
      const segmenter = segmenterOfItsOwn();
      const p = await product(a);
      await queue(a, p.id, segmenter);
      const [claimed] = await claimAll(segmenter);

      const stale = "not-the-lease";
      expect(await repo.renewCutoutLease(claimed.id, stale, 60)).toBe(false);
      expect(
        await repo.completeCutout(claimed.id, stale, "https://x.test/m.png"),
      ).toBe(false);
      expect(await repo.failCutout(claimed.id, stale, "other")).toBe(false);
      expect((await rowsOf(p.id))[0]).toMatchObject({
        status: "running",
        maskUrl: null,
        error: null,
        leaseToken: claimed.leaseToken,
      });

      // The holder renews, and the lease moves on.
      const before = (await rowsOf(p.id))[0].leaseUntil?.getTime() ?? 0;
      expect(
        await repo.renewCutoutLease(claimed.id, claimed.leaseToken, 600),
      ).toBe(true);
      expect((await rowsOf(p.id))[0].leaseUntil?.getTime()).toBeGreaterThan(
        before,
      );

      // Once the row is no longer running, its old lease writes nothing.
      expect(
        await repo.failCutout(claimed.id, claimed.leaseToken, "timeout"),
      ).toBe(true);
      expect(
        await repo.completeCutout(
          claimed.id,
          claimed.leaseToken,
          "https://x.test/late.png",
        ),
      ).toBe(false);
      expect(
        await repo.renewCutoutLease(claimed.id, claimed.leaseToken, 60),
      ).toBe(false);
      expect((await rowsOf(p.id))[0]).toMatchObject({
        status: "failed",
        error: "timeout",
        maskUrl: null,
      });
    });

    it("completing keeps the mask's address; failing keeps the reason", async () => {
      const segmenter = segmenterOfItsOwn();
      const [done, failed] = [await product(a), await product(a)];
      await queue(a, done.id, segmenter);
      await queue(a, failed.id, segmenter);
      const claimed = await claimAll(segmenter);
      const of = (productId: string) => {
        const found = claimed.find((c) => c.productId === productId);
        if (!found) throw new Error("not claimed");
        return found;
      };

      expect(
        await repo.completeCutout(
          of(done.id).id,
          of(done.id).leaseToken,
          "https://stub.local/masks/kept.png",
        ),
      ).toBe(true);
      const doneRow = (await rowsOf(done.id))[0];
      expect(doneRow).toMatchObject({
        status: "done",
        maskUrl: "https://stub.local/masks/kept.png",
        error: null,
        segmenter,
        leaseToken: null,
        leaseUntil: null,
      });
      expect(doneRow.finishedAt).toBeInstanceOf(Date);

      expect(
        await repo.failCutout(
          of(failed.id).id,
          of(failed.id).leaseToken,
          "model-unreachable",
        ),
      ).toBe(true);
      const failedRow = (await rowsOf(failed.id))[0];
      expect(failedRow).toMatchObject({
        status: "failed",
        error: "model-unreachable",
        maskUrl: null,
        leaseToken: null,
        leaseUntil: null,
      });
      expect(failedRow.finishedAt).toBeInstanceOf(Date);
      // A failure the segmenter reported is final: no sweep brings it back.
      expect(await repo.requeueExpiredCutouts(segmenter)).toBe(0);
      expect(await claimAll(segmenter)).toEqual([]);
    });

    it("an expired lease is requeued once, then fails as stopped", async () => {
      const [segmenter, other] = [segmenterOfItsOwn(), segmenterOfItsOwn()];
      const [p, held] = [await product(a), await product(a)];
      const row = await queue(a, p.id, segmenter);
      const live = await queue(a, held.id, segmenter);
      await claimAll(segmenter);

      // Nothing has expired yet; and another segmenter's sweep is not ours.
      expect(await repo.requeueExpiredCutouts(segmenter)).toBe(0);
      await expire(row.id);
      expect(await repo.requeueExpiredCutouts(other)).toBe(0);
      expect((await rowsOf(p.id))[0].status).toBe("running");

      // The process stopped once: the row goes back to the queue.
      expect(await repo.requeueExpiredCutouts(segmenter)).toBe(1);
      expect((await rowsOf(p.id))[0]).toMatchObject({
        status: "queued",
        leaseToken: null,
        leaseUntil: null,
        error: null,
      });
      // A lease still held is left alone.
      expect((await rowsOf(held.id))[0]).toMatchObject({
        id: live.id,
        status: "running",
      });

      // It stopped again on the same row: that is the end of it.
      const [second] = await repo.claimCutouts(segmenter, 5, 60);
      expect(second.id).toBe(row.id);
      await expire(row.id);
      await repo.requeueExpiredCutouts(segmenter);
      const ended = (await rowsOf(p.id))[0];
      expect(ended).toMatchObject({
        status: "failed",
        error: "stopped",
        maskUrl: null,
      });
      expect(await repo.claimCutouts(segmenter, 5, 60)).toEqual([]);
      // The lease the stopped process held writes nothing now.
      expect(
        await repo.completeCutout(
          row.id,
          second.leaseToken,
          "https://x.test/late.png",
        ),
      ).toBe(false);

      // Try again starts it from nothing.
      const again = await queue(a, p.id, segmenter);
      expect(again).toMatchObject({ id: row.id, status: "queued" });
      expect((await rowsOf(p.id))[0].attempt).toBe(0);
      await claimAll(segmenter);
    });

    it("a product deleted while its cut-out runs: completing counts nothing", async () => {
      const segmenter = segmenterOfItsOwn();
      const p = await product(a);
      await queue(a, p.id, segmenter);
      const [claimed] = await claimAll(segmenter);
      expect(await products.deleteProduct(a, p.id)).toEqual({ deleted: true });

      expect(await rowsOf(p.id)).toEqual([]);
      expect(
        await repo.renewCutoutLease(claimed.id, claimed.leaseToken, 60),
      ).toBe(false);
      expect(
        await repo.completeCutout(
          claimed.id,
          claimed.leaseToken,
          "https://stub.local/masks/orphan.png",
        ),
      ).toBe(false);
      expect(
        await repo.failCutout(claimed.id, claimed.leaseToken, "other"),
      ).toBe(false);
      expect(await rowsOf(p.id)).toEqual([]);
    });
  });
});
