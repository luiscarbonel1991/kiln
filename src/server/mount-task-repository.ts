import type { Prisma } from "@prisma/client";
import { parseSettingCardId, slotCardId } from "@/domain/plan";
import { assertDatabaseUrl, db } from "@/lib/db";
import type { ProviderMode } from "@/server/generation-repository";

// Persistence for the mounts Kiln owes: one row (MountTask) per setting that
// asked to be mounted when it landed, written with that landing and run by
// the mount loop under a lease, as cut-outs are. Free and local: never a
// GenerationJob, never counted as spend. Every closing write is guarded by
// the lease token and by the row still running, so a loop that lost its lease
// (or whose row went with its project) changes nothing. Every time is the
// database's.

// Why a mount was not made: the frame is not what it was when its setting
// was bought.
export type MountSkip =
  | "dial"
  | "off"
  | "newer"
  | "mounted"
  | "approved"
  | "cutout"
  | "refused"
  | "busy";
export type MountFailure = "stopped" | "timeout" | "other";

export interface ClaimedMount {
  id: string;
  leaseToken: string;
  attempt: number;
  makerId: string;
  projectId: string;
  // The frame's card, not its setting's.
  cardId: string;
  settingJobId: string;
}

// Two tries in all, whether the first failed or its lease expired.
const MAX_ATTEMPTS = 2;

// How long a landing waits for its project, held by a deletion or a change of
// the plan: under the transaction's own 5 s.
const HOLD_LIMIT = "2000ms";

// Hold the project's row before its job is changed and a mount is added, the
// order a deletion takes them in; false when it is gone or another studio's.
// The weakest lock that waits for a deletion: an autosave neither waits for it
// nor holds it back. The limit is on this wait alone.
export async function holdProject(
  tx: Prisma.TransactionClient,
  input: { projectId: string; makerId: string },
): Promise<boolean> {
  await tx.$executeRaw`SELECT set_config('lock_timeout', ${HOLD_LIMIT}, true)`;
  const held = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Project"
    WHERE "id" = ${input.projectId} AND "makerId" = ${input.makerId}
    FOR KEY SHARE`;
  await tx.$executeRaw`SELECT set_config('lock_timeout', '0', true)`;
  return held.length === 1;
}

// Leave a landed setting's mount waiting, in the transaction that lands it
// and with its project held (holdProject). One per setting: asked for again,
// the first stays as it is. Raw, so it is stamped by the database's clock.
export async function queueMount(
  tx: Prisma.TransactionClient,
  job: {
    id: string;
    makerId: string;
    projectId: string;
    // The setting's own card id; the mount is for its frame's.
    cardId: string;
    batchId: string | null;
    mode: string;
  },
): Promise<void> {
  const frame = parseSettingCardId(job.cardId);
  if (!frame) return;
  await tx.$executeRaw`
    INSERT INTO "MountTask"
      ("id", "makerId", "projectId", "cardId", "settingJobId", "batchId",
       "mode", "queuedAt")
    VALUES
      (gen_random_uuid()::text, ${job.makerId}, ${job.projectId},
       ${slotCardId(frame.destinationId, frame.slotKey)}, ${job.id},
       ${job.batchId}, ${job.mode}, clock_timestamp())
    ON CONFLICT ("settingJobId") DO NOTHING`;
}

// Claim the next mount of this mode, under a lease; null when none can run.
// Studios take turns: the one served longest ago first (one never served
// before all), then the longest in the queue, so five frames of one studio do
// not hold back another's one. `except` are the studios already mounting.
// SKIP LOCKED: two loops never take the same row.
export async function claimMount(
  mode: ProviderMode,
  leaseSec: number,
  except: string[],
): Promise<ClaimedMount | null> {
  assertDatabaseUrl();
  const [claimed] = await db.$queryRaw<ClaimedMount[]>`
    WITH next AS (
      SELECT m."id" FROM "MountTask" m
      WHERE m."status" = 'queued' AND m."mode" = ${mode}
        AND NOT (m."makerId" = ANY(${except}::text[]))
      ORDER BY
        (SELECT max(d."startedAt") FROM "MountTask" d
         WHERE d."makerId" = m."makerId") NULLS FIRST,
        m."queuedAt", m."id"
      LIMIT 1
      FOR UPDATE OF m SKIP LOCKED
    )
    UPDATE "MountTask" AS m
    SET "status" = 'running',
        "attempt" = m."attempt" + 1,
        "leaseToken" = gen_random_uuid()::text,
        "startedAt" = now(),
        "leaseUntil" = now() + make_interval(secs => ${leaseSec}::int)
    FROM next
    WHERE m."id" = next."id"
    RETURNING m."id", m."leaseToken", m."attempt", m."makerId",
      m."projectId", m."cardId", m."settingJobId"`;
  return claimed ?? null;
}

// Extend a running mount's lease. false = the lease was lost, or the row went
// with its project: the loop stops writing for it.
export async function renewMountLease(
  id: string,
  token: string,
  leaseSec: number,
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE "MountTask"
    SET "leaseUntil" = now() + make_interval(secs => ${leaseSec}::int)
    WHERE "id" = ${id} AND "leaseToken" = ${token} AND "status" = 'running'`;
  return count === 1;
}

// A claimed mount that could not start goes back as if never claimed: its
// place, its try and its studio's turn are kept.
export async function giveBackMount(
  id: string,
  token: string,
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE "MountTask"
    SET "status" = 'queued',
        "attempt" = "attempt" - 1,
        "startedAt" = NULL,
        "leaseToken" = NULL,
        "leaseUntil" = NULL
    WHERE "id" = ${id} AND "leaseToken" = ${token} AND "status" = 'running'`;
  return count === 1;
}

// A failed try: back to the queue in its place the first time, failed with
// its code the second. What became of the row, or null when it was not this
// claim's to end.
export async function failMount(
  id: string,
  token: string,
  code: MountFailure,
): Promise<"queued" | "failed" | null> {
  const [row] = await db.$queryRaw<{ status: "queued" | "failed" }[]>`
    UPDATE "MountTask"
    SET "status" = CASE
          WHEN "attempt" < ${MAX_ATTEMPTS}::int THEN 'queued'
          ELSE 'failed' END,
        "reason" = CASE
          WHEN "attempt" < ${MAX_ATTEMPTS}::int THEN NULL
          ELSE ${code} END,
        "finishedAt" = CASE
          WHEN "attempt" < ${MAX_ATTEMPTS}::int THEN NULL
          ELSE now() END,
        "leaseToken" = NULL,
        "leaseUntil" = NULL
    WHERE "id" = ${id} AND "leaseToken" = ${token} AND "status" = 'running'
    RETURNING "status"`;
  return row?.status ?? null;
}

// A mount that is no longer to be made: an end, never tried again.
export async function skipMount(
  id: string,
  token: string,
  code: MountSkip,
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE "MountTask"
    SET "status" = 'skipped',
        "reason" = ${code},
        "finishedAt" = now(),
        "leaseToken" = NULL,
        "leaseUntil" = NULL
    WHERE "id" = ${id} AND "leaseToken" = ${token} AND "status" = 'running'`;
  return count === 1;
}

// Mounted, in the transaction that writes the take: false = the claim is not
// this one's any more, and the caller undoes the take. After a wait for the
// project's row, so the clock is read now, not at the transaction's start.
export async function closeMount(
  tx: Prisma.TransactionClient,
  id: string,
  token: string,
): Promise<boolean> {
  const count = await tx.$executeRaw`
    UPDATE "MountTask"
    SET "status" = 'done',
        "reason" = NULL,
        "finishedAt" = clock_timestamp(),
        "leaseToken" = NULL,
        "leaseUntil" = NULL
    WHERE "id" = ${id} AND "leaseToken" = ${token} AND "status" = 'running'`;
  return count === 1;
}

// Mounts whose lease expired (the process stopped): back to the queue in
// their place the first time, failed as "stopped" the second. Returns how
// many it moved.
export async function requeueExpiredMounts(
  mode: ProviderMode,
): Promise<number> {
  return db.$executeRaw`
    UPDATE "MountTask"
    SET "status" = CASE
          WHEN "attempt" < ${MAX_ATTEMPTS}::int THEN 'queued'
          ELSE 'failed' END,
        "reason" = CASE
          WHEN "attempt" < ${MAX_ATTEMPTS}::int THEN NULL
          ELSE 'stopped' END,
        "finishedAt" = CASE
          WHEN "attempt" < ${MAX_ATTEMPTS}::int THEN NULL
          ELSE now() END,
        "leaseToken" = NULL,
        "leaseUntil" = NULL
    WHERE "status" = 'running' AND "mode" = ${mode}
      AND "leaseUntil" < now()`;
}
