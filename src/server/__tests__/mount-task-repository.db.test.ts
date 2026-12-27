import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  databaseClock,
  endsWithoutWaitingFor,
  outcome,
  seenWaiting,
  whileHeld,
} from "@/server/__tests__/fixtures/mount-tasks";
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
  // The table's own cases need no repository: it is loaded for the others.
  let repo: typeof import("@/server/mount-task-repository");

  const run = randomUUID().slice(0, 8);
  const makers: string[] = [];
  const LEASE = 120;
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
  const row = (id: string) => db.mountTask.findUniqueOrThrow({ where: { id } });
  const claim = (mode: ProviderMode, except: string[] = []) =>
    repo.claimMount(mode, LEASE, except);
  async function claimed(mode: ProviderMode, except: string[] = []) {
    const task = await claim(mode, except);
    if (!task) throw new Error("nothing was claimed");
    return task;
  }
  const expire = (id: string) =>
    db.mountTask.update({
      where: { id },
      data: { leaseUntil: new Date(Date.now() - MINUTE) },
    });
  const loadRepository = async () => {
    repo = await import("@/server/mount-task-repository");
  };

  afterEach(() => {
    vi.useRealTimers();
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

  describe("adding one", () => {
    beforeAll(loadRepository);

    const job = (bench: Bench, mode: ProviderMode) => ({
      id: `setting-${randomUUID()}`,
      ...bench,
      cardId: "setting:etsy.hero",
      batchId: `batch-${randomUUID()}`,
      mode,
    });

    it("it waits under its job's studio, project, batch and mode", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const setting = job(a, mode);
      await db.$transaction((tx) => repo.queueMount(tx, setting));
      const rows = await db.mountTask.findMany({
        where: { settingJobId: setting.id },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        makerId: a.makerId,
        projectId: a.projectId,
        batchId: setting.batchId,
        mode,
        status: "queued",
        attempt: 0,
        leaseToken: null,
      });
      expect(await db.mountTask.count({ where: { makerId: b.makerId } })).toBe(
        0,
      );
    });

    it("the same setting again leaves the first as it was, and the caller goes on", async () => {
      const a = await studio();
      const setting = job(a, modeOfItsOwn());
      await db.$transaction((tx) => repo.queueMount(tx, setting));
      const task = await claimed(setting.mode);
      const before = await row(task.id);
      await db.$transaction(async (tx) => {
        await repo.queueMount(tx, setting);
        // The transaction it was called in is still a good one.
        await tx.project.update({
          where: { id: a.projectId },
          data: { name: "Went on" },
        });
      });
      expect(
        await db.mountTask.findMany({ where: { settingJobId: setting.id } }),
      ).toEqual([before]);
      expect(
        await db.project.findUniqueOrThrow({ where: { id: a.projectId } }),
      ).toMatchObject({ name: "Went on" });
    });

    it("it lives or dies with the transaction it is added in", async () => {
      const a = await studio();
      const setting = job(a, modeOfItsOwn());
      const undone = new Error("undone");
      await expect(
        db.$transaction(async (tx) => {
          await repo.queueMount(tx, setting);
          throw undone;
        }),
      ).rejects.toBe(undone);
      expect(
        await db.mountTask.findMany({ where: { settingJobId: setting.id } }),
      ).toEqual([]);
    });
  });

  describe("holding the project", () => {
    beforeAll(loadRepository);

    it("it holds a project of its studio; another studio's and one that is gone are not there", async () => {
      const [a, b] = [await studio(), await studio()];
      const hold = (projectId: string, makerId: string) =>
        db.$transaction((tx) => repo.holdProject(tx, { projectId, makerId }));
      expect(await hold(a.projectId, a.makerId)).toBe(true);
      expect(await hold(a.projectId, b.makerId)).toBe(false);
      await deleteProject({ id: a.makerId }, a.projectId);
      expect(await hold(a.projectId, a.makerId)).toBe(false);
    });

    it("a deletion waits for it, and an autosave's write does not", {
      timeout: 30_000,
    }, async () => {
      const a = await studio();
      let deleting: Promise<unknown> = Promise.resolve();
      await whileHeld(
        (tx) => repo.holdProject(tx, a),
        async (held) => {
          await endsWithoutWaitingFor(
            held.pid,
            db.project.update({
              where: { id: a.projectId },
              data: { name: "Saved meanwhile" },
            }),
          );
          deleting = outcome(deleteProject({ id: a.makerId }, a.projectId));
          await seenWaiting(
            held.pid,
            /FROM "Project"[\s\S]*FOR UPDATE/,
            deleting,
          );
          await held.release();
        },
      );
      expect(await deleting).toEqual({ value: undefined });
    });

    it("its limit is on that wait alone, not on what the transaction does next", async () => {
      const a = await studio();
      const limit = await db.$transaction(async (tx) => {
        await repo.holdProject(tx, a);
        const [{ value }] = await tx.$queryRaw<{ value: string }[]>`
          SELECT current_setting('lock_timeout') AS "value"`;
        return value;
      });
      expect(limit).toBe("0");
    });

    it("a database with a limit of its own has it back after that wait", async () => {
      const { PrismaClient } = await import("@prisma/client");
      const { PrismaPg } = await import("@prisma/adapter-pg");
      const a = await studio();
      const limited = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: process.env.DATABASE_URL,
          options: "-c lock_timeout=7s",
        }),
      });
      try {
        const limit = await limited.$transaction(async (tx) => {
          expect(await repo.holdProject(tx, a)).toBe(true);
          const [{ value }] = await tx.$queryRaw<{ value: string }[]>`
            SELECT current_setting('lock_timeout') AS "value"`;
          return value;
        });
        expect(limit).toBe("7s");
      } finally {
        await limited.$disconnect();
      }
    });
  });

  describe("claiming", () => {
    beforeAll(loadRepository);

    it("a claimed mount says whose it is and for which setting, under a lease", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const first = await waiting(a, mode, 2);
      const other = await waiting(b, mode, 1);
      const task = await claimed(mode);
      expect(task).toEqual({
        id: first.id,
        leaseToken: expect.any(String),
        attempt: 1,
        makerId: a.makerId,
        projectId: a.projectId,
        cardId: "etsy.hero",
        settingJobId: first.settingJobId,
      });
      expect(task.leaseToken).not.toBe("");
      const saved = await row(first.id);
      expect(saved).toMatchObject({
        status: "running",
        attempt: 1,
        leaseToken: task.leaseToken,
        finishedAt: null,
      });
      expect(saved.queuedAt).toEqual(first.queuedAt);
      const [startedAt, leaseUntil] = [saved.startedAt, saved.leaseUntil];
      if (!startedAt || !leaseUntil) throw new Error("no lease was stamped");
      const lease = leaseUntil.getTime() - startedAt.getTime();
      expect(Math.abs(lease - LEASE * 1000)).toBeLessThan(1000);
      expect(await row(other.id)).toEqual(other);
    });

    it("nothing waiting is nothing claimed", async () => {
      expect(await claim(modeOfItsOwn())).toBeNull();
    });

    it("two claims at once take different rows, and one row is taken once", {
      timeout: 30_000,
    }, async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const first = await waiting(a, mode, 2);
      const second = await waiting(b, mode, 1);
      await whileHeld(
        // Another server's claim has the first row, not yet committed.
        (tx) => tx.$queryRaw`
          SELECT "id" FROM "MountTask" WHERE "id" = ${first.id} FOR UPDATE`,
        async (held) => {
          const task = await endsWithoutWaitingFor(held.pid, claim(mode));
          expect(task?.id).toBe(second.id);
          expect(await endsWithoutWaitingFor(held.pid, claim(mode))).toBeNull();
          await held.release();
        },
      );
      expect((await claimed(mode)).id).toBe(first.id);
      expect(await claim(mode)).toBeNull();
    });

    it("five of one studio do not hold back another's one", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const names = new Map<string, string>();
      for (const [i, minutes] of [60, 50, 40, 30, 20].entries()) {
        names.set((await waiting(a, mode, minutes)).id, `a${i + 1}`);
      }
      names.set((await waiting(b, mode, 1)).id, "b1");
      const order: (string | undefined)[] = [];
      for (;;) {
        const task = await claim(mode);
        if (!task) break;
        order.push(names.get(task.id));
        expect(await repo.skipMount(task.id, task.leaseToken, "off")).toBe(
          true,
        );
      }
      expect(order).toEqual(["a1", "b1", "a2", "a3", "a4", "a5"]);
    });

    it("two studios with several each go by turns, the one served longest ago first", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const names = new Map<string, string>();
      // All of A's joined before any of B's.
      for (const [name, bench, minutes] of [
        ["a1", a, 60],
        ["a2", a, 50],
        ["a3", a, 40],
        ["b1", b, 30],
        ["b2", b, 20],
      ] as const) {
        names.set((await waiting(bench, mode, minutes)).id, name);
      }
      const order: (string | undefined)[] = [];
      let served = await databaseClock();
      for (;;) {
        const task = await claim(mode);
        if (!task) break;
        order.push(names.get(task.id));
        await repo.skipMount(task.id, task.leaseToken, "off");
        // Turns are told apart by the millisecond.
        const at = served.getTime();
        while (served.getTime() <= at + 1) served = await databaseClock();
      }
      expect(order).toEqual(["a1", "b1", "a2", "b2", "a3"]);
    });

    it("a studio that is mounting is passed over", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const first = await waiting(a, mode, 2);
      const second = await waiting(b, mode, 1);
      expect(await claim(mode, [a.makerId, b.makerId])).toBeNull();
      expect((await claimed(mode, [a.makerId])).id).toBe(second.id);
      // Passing it over cost it nothing.
      expect(await row(first.id)).toEqual(first);
      expect((await claimed(mode)).id).toBe(first.id);
    });

    it("a mock run and a live one never take each other's", async () => {
      const [a, b] = [await studio(), await studio()];
      const [mock, live] = [modeOfItsOwn(), modeOfItsOwn()];
      const mocked = await waiting(a, mock, 2);
      const real = await waiting(b, live, 1);
      expect((await claimed(live)).id).toBe(real.id);
      expect(await claim(live)).toBeNull();
      expect((await claimed(mock)).id).toBe(mocked.id);
      // Nor does either's sweep touch the other's expired leases.
      await expire(mocked.id);
      await expire(real.id);
      const before = await row(mocked.id);
      expect(await repo.requeueExpiredMounts(live)).toBe(1);
      expect(await row(mocked.id)).toEqual(before);
      expect(await row(real.id)).toMatchObject({ status: "queued" });
    });
  });

  describe("a claimed mount's end", () => {
    beforeAll(loadRepository);

    it("given back it keeps its place and its try", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const first = await waiting(a, mode, 2);
      const other = await waiting(b, mode, 1);
      const task = await claimed(mode);
      expect(await repo.giveBackMount(task.id, task.leaseToken)).toBe(true);
      // As if it had never been claimed, so its studio's turn is not spent.
      expect(await row(first.id)).toEqual(first);
      const again = await claimed(mode);
      expect(again).toMatchObject({ id: first.id, attempt: 1 });
      expect(again.leaseToken).not.toBe(task.leaseToken);
      expect((await claimed(mode)).id).toBe(other.id);
    });

    it("a second try given back is still the second try", async () => {
      const a = await studio();
      const mode = modeOfItsOwn();
      const { id } = await waiting(a, mode, 1);
      const first = await claimed(mode);
      await repo.failMount(id, first.leaseToken, "other");
      const second = await claimed(mode);
      expect(second.attempt).toBe(2);
      expect(await repo.giveBackMount(id, second.leaseToken)).toBe(true);
      expect(await row(id)).toMatchObject({ status: "queued", attempt: 1 });
      const third = await claimed(mode);
      expect(third).toMatchObject({ id, attempt: 2 });
      expect(await repo.failMount(id, third.leaseToken, "other")).toBe(
        "failed",
      );
    });

    it("a try that fails goes back once, then fails", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const mine = await waiting(a, mode, 2);
      const other = await waiting(b, mode, 1);
      const first = await claimed(mode);
      expect(first.id).toBe(mine.id);
      expect(await repo.failMount(mine.id, first.leaseToken, "other")).toBe(
        "queued",
      );
      const back = await row(mine.id);
      expect(back).toMatchObject({
        status: "queued",
        attempt: 1,
        leaseToken: null,
        leaseUntil: null,
        finishedAt: null,
      });
      expect(back.queuedAt).toEqual(mine.queuedAt);
      // Its studio was served: the other one goes before its second try.
      expect((await claimed(mode)).id).toBe(other.id);
      const second = await claimed(mode);
      expect(second).toMatchObject({ id: mine.id, attempt: 2 });
      expect(await repo.failMount(mine.id, second.leaseToken, "timeout")).toBe(
        "failed",
      );
      const failed = await row(mine.id);
      expect(failed).toMatchObject({
        status: "failed",
        reason: "timeout",
        attempt: 2,
        leaseToken: null,
        leaseUntil: null,
      });
      expect(failed.finishedAt).toBeInstanceOf(Date);
      expect(await claim(mode)).toBeNull();
    });

    it("an expired lease goes back once, keeping its place, then is stopped", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const mine = await waiting(a, mode, 2);
      await waiting(b, mode, 1);
      await claimed(mode);
      const live = await claimed(mode);
      await expire(mine.id);
      // Only the lease that ended: the other studio's is still running.
      expect(await repo.requeueExpiredMounts(mode)).toBe(1);
      expect(await row(live.id)).toMatchObject({
        status: "running",
        leaseToken: live.leaseToken,
      });
      const back = await row(mine.id);
      expect(back).toMatchObject({
        status: "queued",
        attempt: 1,
        leaseToken: null,
        leaseUntil: null,
        finishedAt: null,
      });
      expect(back.queuedAt).toEqual(mine.queuedAt);

      expect(await claimed(mode)).toMatchObject({ id: mine.id, attempt: 2 });
      await expire(mine.id);
      expect(await repo.requeueExpiredMounts(mode)).toBe(1);
      const stopped = await row(mine.id);
      expect(stopped).toMatchObject({
        status: "failed",
        reason: "stopped",
        attempt: 2,
        leaseToken: null,
        leaseUntil: null,
      });
      expect(stopped.finishedAt).toBeInstanceOf(Date);
      expect(await repo.requeueExpiredMounts(mode)).toBe(0);
      expect(await claim(mode)).toBeNull();
    });

    it("a failure and a lease that ended are two tries, whichever came first", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const { id: failedFirst } = await waiting(a, mode, 2);
      const one = await claimed(mode);
      await repo.failMount(failedFirst, one.leaseToken, "other");
      await claimed(mode);
      await expire(failedFirst);
      await repo.requeueExpiredMounts(mode);
      expect(await row(failedFirst)).toMatchObject({
        status: "failed",
        reason: "stopped",
      });

      const { id: stoppedFirst } = await waiting(b, mode, 1);
      await claimed(mode);
      await expire(stoppedFirst);
      await repo.requeueExpiredMounts(mode);
      const two = await claimed(mode);
      expect(await repo.failMount(stoppedFirst, two.leaseToken, "other")).toBe(
        "failed",
      );
      expect(await row(stoppedFirst)).toMatchObject({
        status: "failed",
        reason: "other",
      });
    });

    it("a skip is an end, with its code", async () => {
      const a = await studio();
      const mode = modeOfItsOwn();
      const { id } = await waiting(a, mode, 1);
      const task = await claimed(mode);
      expect(await repo.skipMount(id, task.leaseToken, "newer")).toBe(true);
      const skipped = await row(id);
      expect(skipped).toMatchObject({
        status: "skipped",
        reason: "newer",
        attempt: 1,
        leaseToken: null,
        leaseUntil: null,
      });
      expect(skipped.finishedAt).toBeInstanceOf(Date);
      expect(await claim(mode)).toBeNull();
    });

    it("a lease is renewed from now, for its holder", async () => {
      const a = await studio();
      const mode = modeOfItsOwn();
      const { id } = await waiting(a, mode, 1);
      const task = await claimed(mode);
      await expire(id);
      const before = await databaseClock();
      expect(await repo.renewMountLease(id, task.leaseToken, LEASE)).toBe(true);
      const { leaseUntil } = await row(id);
      expect(leaseUntil?.getTime()).toBeGreaterThanOrEqual(
        before.getTime() + LEASE * 1000 - 1,
      );
      expect(await repo.requeueExpiredMounts(mode)).toBe(0);
    });

    it("it is done together with the take it is closed with, or not at all", async () => {
      const a = await studio();
      const mode = modeOfItsOwn();
      const { id } = await waiting(a, mode, 1);
      const task = await claimed(mode);
      const undone = new Error("undone");
      await expect(
        db.$transaction(async (tx) => {
          expect(await repo.closeMount(tx, id, task.leaseToken)).toBe(true);
          throw undone;
        }),
      ).rejects.toBe(undone);
      expect(await row(id)).toMatchObject({
        status: "running",
        leaseToken: task.leaseToken,
      });
      expect(
        await db.$transaction((tx) => repo.closeMount(tx, id, task.leaseToken)),
      ).toBe(true);
      const done = await row(id);
      expect(done).toMatchObject({
        status: "done",
        reason: null,
        leaseToken: null,
        leaseUntil: null,
      });
      expect(done.finishedAt).toBeInstanceOf(Date);
    });

    it("every end needs the claim's token and a running row", async () => {
      const [a, b] = [await studio(), await studio()];
      const mode = modeOfItsOwn();
      const token = `lease-${randomUUID()}`;
      const ends = {
        renewed: (id: string, held: string) =>
          repo.renewMountLease(id, held, LEASE),
        "given back": (id: string, held: string) =>
          repo.giveBackMount(id, held),
        failed: (id: string, held: string) => repo.failMount(id, held, "other"),
        skipped: (id: string, held: string) => repo.skipMount(id, held, "off"),
        closed: (id: string, held: string) =>
          db.$transaction((tx) => repo.closeMount(tx, id, held)),
      };
      const nothing = (name: string) => (name === "failed" ? null : false);
      const lease = {
        attempt: 1,
        leaseToken: token,
        leaseUntil: new Date(Date.now() + 5 * MINUTE),
        startedAt: new Date(),
      };
      // Another studio's mount under way, which no end of these reaches.
      const theirs = await waiting(b, mode, 1, {
        ...lease,
        status: "running",
        leaseToken: `lease-${randomUUID()}`,
      });
      const running = await waiting(a, mode, 1, {
        ...lease,
        status: "running",
      });
      const over = await Promise.all(
        ["queued", "done", "failed", "skipped"].map((status) =>
          // Its token left on it, so the status alone must refuse.
          waiting(a, mode, 1, { ...lease, status }),
        ),
      );
      for (const [name, end] of Object.entries(ends)) {
        expect(await end(running.id, "another-lease"), name).toBe(
          nothing(name),
        );
        expect(await end(theirs.id, token), name).toBe(nothing(name));
        for (const task of over) {
          expect(await end(task.id, token), `${name}, ${task.status}`).toBe(
            nothing(name),
          );
        }
      }
      for (const task of [theirs, running, ...over]) {
        expect(await row(task.id)).toEqual(task);
      }
      // Its project gone, there is no row to end, and nothing throws.
      await deleteProject({ id: a.makerId }, a.projectId);
      for (const [name, end] of Object.entries(ends)) {
        expect(await end(running.id, token), name).toBe(nothing(name));
      }
      expect(await row(theirs.id)).toEqual(theirs);
    });
  });

  it("every time is the database's, whatever the server's clock says", async () => {
    await loadRepository();
    const [a, b] = [await studio(), await studio()];
    const mode = modeOfItsOwn();
    const from = await databaseClock();
    // This server's clock is a day ahead.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 24 * 60 * MINUTE });
    const ids: string[] = [];
    for (const bench of [a, a, b, b]) {
      const id = `setting-${randomUUID()}`;
      await db.$transaction((tx) =>
        repo.queueMount(tx, {
          id,
          ...bench,
          cardId: "setting:etsy.hero",
          batchId: null,
          mode,
        }),
      );
      ids.push(id);
    }
    const closed = await claimed(mode);
    await db.$transaction((tx) =>
      repo.closeMount(tx, closed.id, closed.leaseToken),
    );
    const skipped = await claimed(mode);
    await repo.skipMount(skipped.id, skipped.leaseToken, "off");
    const renewed = await claimed(mode);
    await repo.renewMountLease(renewed.id, renewed.leaseToken, LEASE);
    // A lease that has minutes left has not expired for anyone.
    expect(await repo.requeueExpiredMounts(mode)).toBe(0);
    for (let tries = 0; tries < 2; tries++) {
      const failed = await claimed(mode);
      await repo.failMount(failed.id, failed.leaseToken, "other");
    }
    const to = await databaseClock();
    vi.useRealTimers();

    const rows = await db.mountTask.findMany({
      where: { settingJobId: { in: ids } },
    });
    expect(rows.map((r: { status: string }) => r.status).sort()).toEqual([
      "done",
      "failed",
      "running",
      "skipped",
    ]);
    // The columns keep milliseconds, rounded.
    const within = (at: Date | null, late = 0) =>
      at !== null &&
      at.getTime() >= from.getTime() - 1 &&
      at.getTime() <= to.getTime() + late + 1;
    for (const task of rows) {
      expect(within(task.queuedAt), `${task.status} queued`).toBe(true);
      expect(within(task.startedAt), `${task.status} started`).toBe(true);
      if (task.status === "running") {
        expect(within(task.leaseUntil, LEASE * 1000), "its lease").toBe(true);
      } else {
        expect(within(task.finishedAt), `${task.status} ended`).toBe(true);
      }
    }
  });
});
