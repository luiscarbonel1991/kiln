import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { ProviderMode } from "@/server/generation-repository";

// The mounts Kiln owes, against a real, throwaway Postgres (see
// project-repository.db.test.ts for the setup). Each test makes its own
// studios, since a turn depends on what a studio was served before, and
// queues in a mode of its own, so no loop and no other file claims its rows.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

describe.skipIf(!enabled)("the mounts Kiln owes (database)", async () => {
  const { db } = await import("@/lib/db");
  const { deleteProject } = await import("@/server/project-repository");

  const run = randomUUID().slice(0, 8);
  const makers: string[] = [];
  const MINUTE = 60_000;
  const modeOfItsOwn = () => `mount-${randomUUID()}` as ProviderMode;

  interface Bench {
    makerId: string;
    projectId: string;
  }
  async function studio(): Promise<Bench> {
    const maker = await db.maker.create({
      data: {
        slug: `mount-task-${run}-${makers.length}`,
        name: `Mount task ${makers.length}`,
      },
      select: { id: true },
    });
    makers.push(maker.id);
    const project = await db.project.create({
      data: {
        makerId: maker.id,
        name: "Mount task",
        type: "listing-kit",
        phase: "generation",
      },
      select: { id: true },
    });
    return { makerId: maker.id, projectId: project.id };
  }

  // A mount that has waited for that many minutes.
  const waiting = (
    bench: Bench,
    mode: ProviderMode,
    minutes: number,
    over: Record<string, unknown> = {},
  ) =>
    db.mountTask.create({
      data: {
        ...bench,
        cardId: "etsy.hero",
        settingJobId: `setting-${randomUUID()}`,
        mode,
        queuedAt: new Date(Date.now() - minutes * MINUTE),
        ...over,
      },
    });

  afterAll(async () => {
    const makerId = { in: makers };
    // A project takes its mounts with it.
    await db.project.deleteMany({ where: { makerId } });
    await db.maker.deleteMany({ where: { id: makerId } });
  });

  describe("the table", () => {
    it("a mount that waits has one foreign key, its project's", async () => {
      const keys = await db.$queryRaw<
        { column: string; parent: string; onDelete: string }[]
      >`
        SELECT a."attname" AS "column", p."relname" AS "parent",
               c."confdeltype"::text AS "onDelete"
        FROM pg_constraint c
        JOIN pg_class p ON p."oid" = c."confrelid"
        JOIN pg_attribute a
          ON a."attrelid" = c."conrelid" AND a."attnum" = ANY(c."conkey")
        WHERE c."conrelid" = to_regclass('"MountTask"') AND c."contype" = 'f'`;
      // "c" is cascade.
      expect(keys).toEqual([
        { column: "projectId", parent: "Project", onDelete: "c" },
      ]);
    });

    it("a new row waits its turn: no try, no lease, no reason", async () => {
      const bench = await studio();
      const task = await db.mountTask.create({
        data: {
          ...bench,
          cardId: "etsy.hero",
          settingJobId: `setting-${randomUUID()}`,
          mode: modeOfItsOwn(),
        },
      });
      expect(task).toMatchObject({
        batchId: null,
        status: "queued",
        reason: null,
        attempt: 0,
        leaseToken: null,
        leaseUntil: null,
        startedAt: null,
        finishedAt: null,
      });
      expect(task.queuedAt).toBeInstanceOf(Date);
    });

    it("one setting has one mount waiting, whoever adds it", async () => {
      const [a, b] = [await studio(), await studio()];
      const first = await waiting(a, modeOfItsOwn(), 1);
      for (const bench of [a, b]) {
        await expect(
          waiting(bench, modeOfItsOwn(), 1, {
            settingJobId: first.settingJobId,
          }),
        ).rejects.toMatchObject({ code: "P2002" });
      }
      expect(
        await db.mountTask.findMany({
          where: { settingJobId: first.settingJobId },
        }),
      ).toEqual([first]);
    });

    it("a deleted project takes its waiting mounts with it, and no one else's", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      await waiting(a, mode, 2);
      await waiting(a, mode, 1);
      const kept = await waiting(b, mode, 1);
      await deleteProject({ id: a.makerId }, a.projectId);
      expect(
        await db.mountTask.findMany({
          where: { makerId: { in: [a.makerId, b.makerId] } },
        }),
      ).toEqual([kept]);
    });
  });
});
