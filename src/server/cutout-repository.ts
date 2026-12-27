import type { Prisma } from "@prisma/client";
import { assertDatabaseUrl, db } from "@/lib/db";
import type { MakerRef } from "@/server/maker-repository";
import { getProduct } from "@/server/product-repository";

// Persistence for a product photo's cut-outs: one row per product and photo
// (PhotoCutout), queued by a person and run by the cut-out loop under a
// lease, as the generation queue's jobs are. It is not that queue: a cut-out
// is free and local, has no project, card or price, and is never counted as
// spend. Every closing write is guarded by the lease token, so a loop that
// lost its lease (or whose row went with its product) changes nothing.

export type CutoutStatus = "queued" | "running" | "done" | "failed";

export interface CutoutRow {
  id: string;
  productId: string;
  photoUrl: string;
  maskUrl: string | null;
  status: CutoutStatus;
  // What made the mask, or will.
  segmenter: string;
  // A reason code (src/lib/cutout-reasons.ts), never text.
  error: string | null;
}

export interface ClaimedCutout {
  id: string;
  leaseToken: string;
  attempt: number;
  makerId: string;
  productId: string;
  photoUrl: string;
}

// A lease that expired is put back once; the second time the row fails.
const MAX_ATTEMPTS = 2;

// How many cut-outs one studio may have queued or running at once. The
// queue is one for every studio on this Kiln and runs one cut-out at a
// time, so without a limit one studio's photos could hold all the others.
// Counted by segmenter, as the queue is claimed: rows left under a
// segmenter this Kiln no longer runs wait for nobody and fill no place.
export const MAX_WAITING = 5;

const SELECT = {
  id: true,
  productId: true,
  photoUrl: true,
  maskUrl: true,
  status: true,
  segmenter: true,
  error: true,
} as const;

const asRow = (row: Omit<CutoutRow, "status"> & { status: string }) =>
  row as CutoutRow;

// The one cut-out of that product and photo, or null. A product whose photo
// was replaced has a row per photo: only the saved photo's is its cut-out.
export async function cutoutOf(
  maker: MakerRef,
  productId: string,
  photoUrl: string,
  client: Prisma.TransactionClient = db,
): Promise<CutoutRow | null> {
  assertDatabaseUrl();
  const row = await client.photoCutout.findFirst({
    where: { makerId: maker.id, productId, photoUrl },
    select: SELECT,
  });
  return row ? asRow(row) : null;
}

// Ask for the cut-out of a product's saved photo, by the segmenter this Kiln
// runs. The photo's address comes from the stored product only. null = no
// such product in this studio. A row already queued, running or done by that
// segmenter is returned as it is; a failed one, or one of another segmenter
// (a stand-in's mask, when the model now runs), is the same row started
// again from nothing, at the back of the queue: queuedAt is when it joined,
// by the database's clock, and the claim takes the oldest. A studio that
// already has MAX_WAITING queued or running is refused as "full", and
// nothing is written.
export async function queueCutout(
  maker: MakerRef,
  productId: string,
  segmenter: string,
): Promise<CutoutRow | { refused: "no-photo" | "full" } | null> {
  const product = await getProduct(maker, productId);
  if (!product) return null;
  if (product.source.kind !== "photo") return { refused: "no-photo" };
  const photoUrl = product.source.assetUrl;

  const existing = await cutoutOf(maker, productId, photoUrl);
  if (
    existing &&
    existing.segmenter === segmenter &&
    existing.status !== "failed"
  ) {
    return existing;
  }
  try {
    const full = await db.$transaction(async (tx) => {
      // The count and the write are one transaction behind a lock that
      // belongs to this studio, held until it ends: of two requests that
      // both find four, the second waits and then counts five.
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`cutout-queue:${maker.id}`}, 0))`;
      const waiting = await tx.photoCutout.count({
        where: {
          makerId: maker.id,
          segmenter,
          status: { in: ["queued", "running"] },
        },
      });
      if (waiting >= MAX_WAITING) return true;
      if (!existing) {
        const created = await tx.photoCutout.create({
          data: {
            makerId: maker.id,
            productId,
            photoUrl,
            status: "queued",
            segmenter,
          },
          select: { id: true },
        });
        await tx.$executeRaw`
          UPDATE "PhotoCutout" SET "queuedAt" = now()
          WHERE "id" = ${created.id} AND "makerId" = ${maker.id}`;
        return false;
      }
      // Guarded by the state it was read in: of two clicks, one requeues.
      await tx.$executeRaw`
        UPDATE "PhotoCutout"
        SET "status" = 'queued',
            "segmenter" = ${segmenter},
            "attempt" = 0,
            "error" = NULL,
            "maskUrl" = NULL,
            "leaseToken" = NULL,
            "leaseUntil" = NULL,
            "startedAt" = NULL,
            "finishedAt" = NULL,
            "queuedAt" = now()
        WHERE "id" = ${existing.id} AND "makerId" = ${maker.id}
          AND "status" = ${existing.status}
          AND "segmenter" = ${existing.segmenter}`;
      return false;
    });
    if (full) return { refused: "full" };
  } catch (error) {
    // A second click landed first (the unique key refuses), or the product
    // was deleted in between (the foreign key does).
    const code = (error as { code?: string }).code;
    if (code === "P2003") return null;
    if (code !== "P2002") throw error;
  }
  return cutoutOf(maker, productId, photoUrl);
}

// Claim up to `limit` queued cut-outs of one segmenter, the longest in the
// queue first, under a lease. FOR UPDATE SKIP LOCKED makes concurrent claims take different rows.
// By segmenter, as jobs are claimed by mode: a mock server and a live one on
// one database never run each other's rows.
export async function claimCutouts(
  segmenter: string,
  limit: number,
  leaseSec: number,
): Promise<ClaimedCutout[]> {
  assertDatabaseUrl();
  const claimed = await db.$queryRaw<{ id: string; leaseToken: string }[]>`
    WITH next AS (
      SELECT c."id" FROM "PhotoCutout" c
      WHERE c."status" = 'queued' AND c."segmenter" = ${segmenter}
      ORDER BY c."queuedAt", c."id"
      LIMIT ${limit}::int
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "PhotoCutout" AS c
    SET "status" = 'running',
        "attempt" = c."attempt" + 1,
        "leaseToken" = gen_random_uuid()::text,
        "startedAt" = now(),
        "leaseUntil" = now() + make_interval(secs => ${leaseSec}::int)
    FROM next
    WHERE c."id" = next."id"
    RETURNING c."id", c."leaseToken"`;
  if (claimed.length === 0) return [];
  const tokens = new Map(claimed.map((c) => [c.id, c.leaseToken]));
  const rows = await db.photoCutout.findMany({
    where: { id: { in: [...tokens.keys()] } },
    orderBy: [{ queuedAt: "asc" }, { id: "asc" }],
  });
  return rows.map((row) => ({
    id: row.id,
    leaseToken: tokens.get(row.id) ?? "",
    attempt: row.attempt,
    makerId: row.makerId,
    productId: row.productId,
    photoUrl: row.photoUrl,
  }));
}

// Extend a running cut-out's lease. false = the lease was lost (requeued, or
// the row went with its product): the loop stops writing for it.
export async function renewCutoutLease(
  id: string,
  token: string,
  leaseSec: number,
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE "PhotoCutout"
    SET "leaseUntil" = now() + make_interval(secs => ${leaseSec}::int)
    WHERE "id" = ${id} AND "leaseToken" = ${token} AND "status" = 'running'`;
  return count === 1;
}

// A cut-out's end is stamped by the database's clock, as its start and its
// lease are: a row never ends before it began, whatever the server's clock.
export async function completeCutout(
  id: string,
  token: string,
  maskUrl: string,
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE "PhotoCutout"
    SET "status" = 'done',
        "maskUrl" = ${maskUrl},
        "error" = NULL,
        "finishedAt" = now(),
        "leaseToken" = NULL,
        "leaseUntil" = NULL
    WHERE "id" = ${id} AND "leaseToken" = ${token} AND "status" = 'running'`;
  return count === 1;
}

// A failure is final: only a person's "Try again" queues the row again.
export async function failCutout(
  id: string,
  token: string,
  code: string,
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE "PhotoCutout"
    SET "status" = 'failed',
        "error" = ${code},
        "finishedAt" = now(),
        "leaseToken" = NULL,
        "leaseUntil" = NULL
    WHERE "id" = ${id} AND "leaseToken" = ${token} AND "status" = 'running'`;
  return count === 1;
}

// Cut-outs whose lease expired (the process stopped): back to the queue the
// first time, failed as "stopped" the second. Returns how many it moved. A
// row put back keeps its place (queuedAt is not touched): its studio did
// nothing to lose it.
export async function requeueExpiredCutouts(
  segmenter: string,
): Promise<number> {
  return db.$executeRaw`
    UPDATE "PhotoCutout" AS c
    SET "status" = CASE
          WHEN c."attempt" < ${MAX_ATTEMPTS}::int THEN 'queued'
          ELSE 'failed' END,
        "error" = CASE
          WHEN c."attempt" < ${MAX_ATTEMPTS}::int THEN NULL
          ELSE 'stopped' END,
        "finishedAt" = CASE
          WHEN c."attempt" < ${MAX_ATTEMPTS}::int THEN NULL
          ELSE now() END,
        "leaseToken" = NULL,
        "leaseUntil" = NULL
    WHERE c."status" = 'running' AND c."segmenter" = ${segmenter}
      AND c."leaseUntil" < now()`;
}
