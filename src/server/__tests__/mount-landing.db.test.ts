import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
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
  type Outcome,
  outcome,
  roomPng,
  seenWaiting,
  waitsUntilOver,
  whileHeld,
} from "@/server/__tests__/fixtures/mount-tasks";
import {
  closeSettingStudio,
  markerRecord,
  plannedProject,
  SETTING_URL,
  settingJob,
  settingProduct,
  settingRequest,
} from "@/server/__tests__/fixtures/setting-project";
import {
  imageRequest,
  type Studio,
} from "@/server/__tests__/fixtures/studio-keys";
import type { WorkerDeps } from "@/server/generation-worker";

// A setting that asks for its mount, from its landing to the mount it leaves
// waiting, beside whatever else locks its project; against a real, throwaway
// Postgres (see project-repository.db.test.ts for the setup). Studios of its
// own and modes no worker claims. What must meet is held by a second
// connection and seen waiting (fixtures/mount-tasks.ts), never timed.
const MODE = "mount-landing-test";
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

const LANDING_AT_PROJECT = /FROM "Project"[\s\S]*FOR KEY SHARE/;
const DELETION_AT_PROJECT = /FROM "Project"[\s\S]*FOR UPDATE/;
const AT_ITS_MOUNT = /INSERT INTO[\s\S]*"MountTask"/;
const COULD_NOT_FINISH =
  "Kiln could not finish looking; try again in a moment.";

type Marker = Parameters<typeof markerRecord>[0];

describe.skipIf(!enabled)(
  "a setting and the mount it leaves waiting (database)",
  { timeout: 30_000 },
  async () => {
    const { db } = await import("@/lib/db");
    const repo = await import("@/server/generation-repository");
    const projects = await import("@/server/project-repository");
    const { createWorker } = await import("@/server/generation-worker");
    const { isLockTrouble } = await import("@/server/lock-trouble");
    const { recheckSetting, SettingRefusal } = await import(
      "@/server/setting-repository"
    );
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );

    let a: Studio;
    let b: Studio;
    // A project whose mounts stand in the way of another's: it is never the
    // one a test deletes or saves.
    let bench = "";
    const stamp = Date.now();
    const hero = { destinationId: "etsy", slotKey: "hero" };
    let sku = 0;

    beforeAll(async () => {
      a = await openStudio(`land-a-${stamp}`);
      b = await openStudio(`land-b-${stamp}`);
      bench = await fresh();
    });
    // What a failed test left on its way ends before the next one starts.
    const started: Promise<unknown>[] = [];
    const go = <T>(call: Promise<T>): Promise<Outcome<T>> => {
      const ending = outcome(call);
      started.push(ending);
      return ending;
    };
    afterEach(async () => {
      vi.restoreAllMocks();
      await Promise.all(started.splice(0));
    });
    afterAll(async () => {
      await closeSettingStudio(a);
      await closeSettingStudio(b);
    });

    const fresh = async (studio: Studio = a) =>
      plannedProject(
        studio,
        await settingProduct(studio, `LAND-${stamp}-${++sku}`),
      );
    const asking = { ...settingRequest(), mount: true };
    const running = (
      projectId: string,
      over: Partial<Parameters<typeof settingJob>[1]> = {},
      studio: Studio = a,
    ) =>
      settingJob(studio, {
        mode: MODE,
        projectId,
        cardId: "setting:etsy.hero",
        status: "running",
        callStarted: true,
        actualMicros: 61_000,
        request: asking,
        ...over,
      });
    const land = (
      job: { jobId: string; token: string },
      marker: Marker = "found",
    ) =>
      repo.completeJob(
        job.jobId,
        job.token,
        SETTING_URL(job.jobId),
        null,
        undefined,
        markerRecord(marker, job.jobId) as never,
      );
    const jobRow = (id: string) =>
      db.generationJob.findUniqueOrThrow({ where: { id } });
    // Nobody holds the job's row: whoever waits for the project has not taken
    // the job yet, or a deletion that reaches its jobs next would deadlock
    // with it (a retry would hide that).
    const jobIsFree = async (jobId: string) => {
      const rows = await db.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "GenerationJob"
        WHERE "id" = ${jobId} FOR UPDATE SKIP LOCKED`;
      return rows.length === 1;
    };
    const mountsOf = (jobId: string) =>
      db.mountTask.findMany({ where: { settingJobId: jobId } });
    // The setting as paid for: nothing of it lost, whatever it met.
    const landed = (jobId: string) => ({
      status: "done",
      outputUrl: SETTING_URL(jobId),
      marker: markerRecord("found", jobId),
      actualMicros: 61_000,
      leaseToken: null,
    });

    const holdProject = (projectId: string) => (tx: Prisma.TransactionClient) =>
      tx.$queryRaw`
        SELECT "id" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`;
    const holdHero = (projectId: string) => (tx: Prisma.TransactionClient) =>
      tx.$queryRaw`
        SELECT "cardId" FROM "Card"
        WHERE "projectId" = ${projectId} AND "cardId" = 'etsy.hero'
        FOR UPDATE`;
    // A mount of the same setting not yet committed: whoever adds the real
    // one stops right there, with everything it locked before still locked.
    const holdItsMount = (jobId: string) => (tx: Prisma.TransactionClient) =>
      tx.mountTask.create({
        data: {
          makerId: a.makerId,
          projectId: bench,
          cardId: "etsy.hero",
          settingJobId: jobId,
          mode: `${MODE}-in-the-way`,
        },
      });
    const remove = (projectId: string) =>
      projects.deleteProject(a.as(a.ana), projectId);
    const autosave = async (projectId: string) => {
      const saved = await projects.loadProject(a.as(a.ana), projectId);
      if (!saved) throw new Error("no project to save");
      return () => projects.saveProject(a.as(a.ana), saved, projectId);
    };

    describe("what a landing leaves", () => {
      it("a setting that asks for its mount and whose marker is found leaves one waiting", async () => {
        const [mine, theirs] = [await fresh(a), await fresh(b)];
        const job = await running(mine);
        expect(await land(job)).toBe(true);
        expect(await jobRow(job.jobId)).toMatchObject(landed(job.jobId));
        const rows = await db.mountTask.findMany({
          where: { projectId: { in: [mine, theirs] } },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          makerId: a.makerId,
          projectId: mine,
          // The frame's card, where the take will go.
          cardId: "etsy.hero",
          settingJobId: job.jobId,
          batchId: job.batchId,
          mode: MODE,
          status: "queued",
          reason: null,
          attempt: 0,
          leaseToken: null,
          leaseUntil: null,
          startedAt: null,
          finishedAt: null,
        });
        // Its batch ends as any other's.
        const batch = await db.generationBatch.findUniqueOrThrow({
          where: { id: job.batchId },
        });
        expect(batch.finishedAt).toBeInstanceOf(Date);
      });

      it("the row's studio is the job's", async () => {
        const [mine, theirs] = [await fresh(a), await fresh(b)];
        const jobs = [await running(mine), await running(theirs, {}, b)];
        for (const job of jobs) expect(await land(job)).toBe(true);
        for (const [job, studio, projectId] of [
          [jobs[0], a, mine],
          [jobs[1], b, theirs],
        ] as const) {
          expect(await mountsOf(job.jobId)).toMatchObject([
            { makerId: studio.makerId, projectId },
          ]);
        }
      });

      it.each(["missing", "ambiguous", "cut-off", "unchecked"] as const)(
        "a marker that is %s leaves none",
        async (status) => {
          const job = await running(await fresh());
          expect(await land(job, status)).toBe(true);
          expect(await jobRow(job.jobId)).toMatchObject({
            status: "done",
            marker: markerRecord(status, job.jobId),
          });
          expect(await mountsOf(job.jobId)).toEqual([]);
        },
      );

      it("a setting that does not ask for its mount leaves none", async () => {
        const projectId = await fresh();
        for (const [cardId, request] of [
          ["setting:etsy.hero", settingRequest()],
          ["setting:etsy.in-use", { ...settingRequest(), mount: false }],
        ] as const) {
          const job = await running(projectId, { cardId, request });
          expect(await land(job)).toBe(true);
          expect(await jobRow(job.jobId)).toMatchObject(landed(job.jobId));
          expect(await mountsOf(job.jobId)).toEqual([]);
        }
      });

      it("a landing whose lease was lost leaves none", async () => {
        const job = await running(await fresh());
        expect(await land({ ...job, token: "another-lease" })).toBe(false);
        expect(await jobRow(job.jobId)).toMatchObject({
          status: "running",
          outputUrl: null,
          marker: null,
          leaseToken: job.token,
        });
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      it("a setting whose project was already deleted lands with its cost and leaves none", async () => {
        const projectId = await fresh();
        const job = await running(projectId);
        await remove(projectId);
        expect(await land(job)).toBe(true);
        expect(await jobRow(job.jobId)).toMatchObject({
          ...landed(job.jobId),
          projectId: null,
        });
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      it("every other landing still leaves the project's row alone", async () => {
        const projectId = await fresh();
        const plain = await running(projectId, { request: settingRequest() });
        const unusable = await running(projectId, {
          cardId: "setting:etsy.in-use",
        });
        const take = await running(projectId, {
          cardId: "etsy.lifestyle",
          request: imageRequest("openai", "etsy.lifestyle"),
        });
        await whileHeld(holdProject(projectId), async (held) => {
          for (const call of [
            () => land(plain),
            () => land(unusable, "missing"),
            () => repo.completeJob(take.jobId, take.token, SETTING_URL("take")),
          ]) {
            expect(await endsWithoutWaitingFor(held.pid, go(call()))).toEqual({
              value: true,
            });
          }
        });
        expect(
          await db.card.findUniqueOrThrow({
            where: {
              projectId_cardId: { projectId, cardId: "etsy.lifestyle" },
            },
          }),
        ).toMatchObject({ status: "done", outputs: [SETTING_URL("take")] });
      });
    });

    describe("a landing beside the project's deletion", () => {
      it("deleted first: the setting waits, then lands with its cost and no mount", async () => {
        const projectId = await fresh();
        const job = await running(projectId);
        let deleting: Promise<Outcome<void>> | undefined;
        let landing: Promise<Outcome<boolean>> | undefined;
        let letGo: Date | undefined;
        // The deletion stops half way, at a card, with the project locked.
        await whileHeld(holdHero(projectId), async (held) => {
          deleting = go(remove(projectId));
          const deleter = await seenWaiting(held.pid, /"Project"/, deleting);
          landing = go(land(job));
          await seenWaiting(deleter.pid, LANDING_AT_PROJECT, landing);
          expect(await jobIsFree(job.jobId)).toBe(true);
          letGo = await databaseClock();
          await held.release();
        });
        expect(await deleting).toEqual({ value: undefined });
        expect(await landing).toEqual({ value: true });
        expect(await db.project.count({ where: { id: projectId } })).toBe(0);
        const saved = await jobRow(job.jobId);
        expect(saved).toMatchObject({ ...landed(job.jobId), projectId: null });
        // It ended when it landed, not when it began to wait.
        expect(saved.finishedAt?.getTime()).toBeGreaterThanOrEqual(
          (letGo?.getTime() ?? Number.NaN) - 1,
        );
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      it("the setting first: the deletion waits, then takes the waiting mount with it", async () => {
        const projectId = await fresh();
        const job = await running(projectId);
        let deleting: Promise<Outcome<void>> | undefined;
        let landing: Promise<Outcome<boolean>> | undefined;
        await whileHeld(holdItsMount(job.jobId), async (held) => {
          landing = go(land(job));
          const lander = await seenWaiting(held.pid, AT_ITS_MOUNT, landing);
          // The setting and its mount land together: neither shows yet.
          expect(await jobRow(job.jobId)).toMatchObject({
            status: "running",
            outputUrl: null,
          });
          deleting = go(remove(projectId));
          await seenWaiting(lander.pid, DELETION_AT_PROJECT, deleting);
          await held.undo();
        });
        expect(await landing).toEqual({ value: true });
        expect(await deleting).toEqual({ value: undefined });
        expect(await db.project.count({ where: { id: projectId } })).toBe(0);
        expect(await jobRow(job.jobId)).toMatchObject({
          ...landed(job.jobId),
          projectId: null,
        });
        expect(await mountsOf(job.jobId)).toEqual([]);
      });
    });

    describe("a landing beside an autosave", () => {
      it("a save under way does not hold the setting back", async () => {
        const projectId = await fresh();
        const job = await running(projectId);
        const save = await autosave(projectId);
        let saving: Promise<Outcome<string>> | undefined;
        // The save stops at a card, its write of the project not committed.
        await whileHeld(holdHero(projectId), async (held) => {
          saving = go(save());
          const saver = await seenWaiting(held.pid, /"Card"/, saving);
          expect(await endsWithoutWaitingFor(saver.pid, go(land(job)))).toEqual(
            { value: true },
          );
          // Still open: the setting did land beside it.
          expect((await seenWaiting(held.pid, /"Card"/, saving)).since).toBe(
            saver.since,
          );
          expect(await jobRow(job.jobId)).toMatchObject(landed(job.jobId));
          expect(await mountsOf(job.jobId)).toHaveLength(1);
          await held.release();
        });
        expect(await saving).toEqual({ value: projectId });
        expect(await mountsOf(job.jobId)).toMatchObject([
          { projectId, status: "queued" },
        ]);
      });

      it("a landing under way does not hold the save back", async () => {
        const projectId = await fresh();
        const job = await running(projectId);
        const save = await autosave(projectId);
        let landing: Promise<Outcome<boolean>> | undefined;
        await whileHeld(holdItsMount(job.jobId), async (held) => {
          landing = go(land(job));
          const lander = await seenWaiting(held.pid, AT_ITS_MOUNT, landing);
          expect(await endsWithoutWaitingFor(lander.pid, go(save()))).toEqual({
            value: projectId,
          });
          expect(await jobRow(job.jobId)).toMatchObject({ status: "running" });
          await held.undo();
        });
        expect(await landing).toEqual({ value: true });
        expect(await jobRow(job.jobId)).toMatchObject(landed(job.jobId));
        expect(await mountsOf(job.jobId)).toMatchObject([
          { projectId, status: "queued" },
        ]);
      });
    });

    describe("a paid setting that meets a lock", () => {
      // The worker as it is wired, on this test's own jobs, with a stand-in
      // provider that counts what would have been paid.
      const paidWorker = (mode: string, renewMs: number) => {
        const seen = { calls: 0, renewed: 0, url: "", marker: "" };
        const deps = {
          mode: "mock",
          concurrency: 1,
          leaseSec: 60,
          renewMs,
          sweepMs: 60_000,
          callTimeoutMs: 10_000,
          claimJobs: (_mode: unknown, limit: number, leaseSec: number) =>
            repo.claimJobs(mode as never, limit, leaseSec),
          renewLease: async (id: string, token: string, leaseSec: number) => {
            const kept = await repo.renewLease(id, token, leaseSec);
            if (kept) seen.renewed++;
            return kept;
          },
          markCallStarted: repo.markCallStarted,
          recordCost: repo.recordCost,
          completeJob: repo.completeJob,
          failJob: repo.failJob,
          requeueExpired: async () => 0,
          fallBack: async () => false,
          runnable: () => false,
          overCap: async () => false,
          provider: () => ({
            id: "openai",
            generateBytes: async (
              _input: unknown,
              call: { beforeCall?: () => Promise<void> },
            ) => {
              await call.beforeCall?.();
              seen.calls++;
              return {
                bytes: roomPng(),
                mime: "image/png",
                model: "gpt-image-2",
                usage: {
                  inputTextTokens: 240,
                  inputImageTokens: 0,
                  outputTokens: 4200,
                },
              };
            },
          }),
          videoProvider: () => undefined,
          storeAsset: async () => SETTING_URL(mode),
          markSetting: async () => markerRecord("found", mode),
          log: () => {},
        } as unknown as WorkerDeps;
        return { worker: createWorker(deps), seen };
      };
      const queued = async (projectId: string) => {
        const mode = `${MODE}-${randomUUID()}`;
        const { jobId } = await settingJob(a, {
          mode,
          projectId,
          cardId: "setting:etsy.hero",
          status: "queued",
          request: asking,
        });
        return { mode, jobId };
      };
      // What is said of settings that land without their mount.
      const unmounted = () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        return () =>
          warn.mock.calls.filter((call) =>
            String(call[0]).includes("without its mount"),
          );
      };
      const paid = (mode: string) => ({
        status: "done",
        attempt: 1,
        error: null,
        outputUrl: SETTING_URL(mode),
        marker: markerRecord("found", mode),
        actualMicros: expect.any(Number),
      });

      it("a lock that fails once still leaves the mount waiting, for one paid call", async () => {
        const said = unmounted();
        const projectId = await fresh();
        const { mode, jobId } = await queued(projectId);
        const { worker, seen } = paidWorker(mode, 60_000);
        try {
          await whileHeld(holdProject(projectId), async (held) => {
            worker.wake();
            const idle = go(worker.idle());
            const first = await seenWaiting(held.pid, LANDING_AT_PROJECT, idle);
            // Seen waiting in another transaction: the first one gave up.
            await seenWaiting(held.pid, LANDING_AT_PROJECT, idle, first);
            await held.release();
            await idle;
          });
        } finally {
          worker.stop();
        }
        expect(seen.calls).toBe(1);
        expect(await jobRow(jobId)).toMatchObject(paid(mode));
        expect(await mountsOf(jobId)).toMatchObject([
          { makerId: a.makerId, projectId, status: "queued" },
        ]);
        expect(said()).toEqual([]);
      });

      it("three times, and the setting is kept without a mount", async () => {
        const said = unmounted();
        const projectId = await fresh();
        const { mode, jobId } = await queued(projectId);
        const { worker, seen } = paidWorker(mode, 200);
        try {
          await whileHeld(holdProject(projectId), async (held) => {
            worker.wake();
            const idle = go(worker.idle());
            const first = await seenWaiting(held.pid, LANDING_AT_PROJECT, idle);
            const before = seen.renewed;
            const tries = await waitsUntilOver(
              held.pid,
              LANDING_AT_PROJECT,
              idle,
            );
            expect(tries.map((t) => t.since)).toContain(first.since);
            expect(tries).toHaveLength(3);
            // While it tried, its lease was kept.
            expect(seen.renewed - before).toBeGreaterThan(3);
            // It landed with the project still held.
            expect(await jobRow(jobId)).toMatchObject(paid(mode));
          });
        } finally {
          worker.stop();
        }
        expect(seen.calls).toBe(1);
        expect(await jobRow(jobId)).toMatchObject({
          ...paid(mode),
          projectId,
        });
        expect(await mountsOf(jobId)).toEqual([]);
        // Said once, with the lock that stopped it.
        expect(said()).toHaveLength(1);
        expect(isLockTrouble(said()[0][1])).toBe(true);
      });

      it("a deadlock is tried again, and leaves the mount waiting", async () => {
        const projectId = await fresh();
        const job = await running(projectId);
        let landing: Promise<Outcome<boolean>> | undefined;
        const other = async (tx: Prisma.TransactionClient) => {
          // The database ends the landing and not this one: the first to
          // look for a deadlock is the one that is ended.
          await tx.$executeRaw`SET LOCAL deadlock_timeout = '60s'`;
          await holdItsMount(job.jobId)(tx);
        };
        await whileHeld(other, async (held) => {
          let wanting: Promise<Outcome<unknown>> | undefined;
          await whileHeld(
            (tx) => tx.$queryRaw`
              SELECT "id" FROM "GenerationJob"
              WHERE "id" = ${job.jobId} FOR UPDATE`,
            async (gate) => {
              // The landing has the project and waits for its job; the other
              // side has the mount and waits for the project.
              landing = go(land(job));
              const lander = await seenWaiting(
                gate.pid,
                /"GenerationJob"/,
                landing,
              );
              wanting = go(Promise.resolve(holdProject(projectId)(held.tx)));
              await seenWaiting(lander.pid, DELETION_AT_PROJECT, wanting);
              await gate.release();
            },
          );
          // The landing was ended, and gave the project up.
          expect(await wanting).toMatchObject({ value: [{ id: projectId }] });
          await seenWaiting(held.pid, LANDING_AT_PROJECT, landing as never);
          await held.undo();
        });
        expect(await landing).toEqual({ value: true });
        expect(await jobRow(job.jobId)).toMatchObject(landed(job.jobId));
        expect(await mountsOf(job.jobId)).toHaveLength(1);
      });

      // Replaces the next transaction alone; the ones after it are real.
      type Run = (...args: unknown[]) => Promise<unknown>;
      const nextTransaction = (
        instead: (real: () => Promise<unknown>) => Run,
      ) => {
        const real = db.$transaction.bind(db) as unknown as Run;
        return vi
          .spyOn(db, "$transaction")
          .mockImplementationOnce(((...args: unknown[]) =>
            instead(() => real(...args))(...args)) as never);
      };
      const prismaError = async (code: string) => {
        const { Prisma } = await import("@prisma/client");
        return new Prisma.PrismaClientKnownRequestError(
          "Transaction API error",
          { code, clientVersion: Prisma.prismaVersion.client },
        );
      };

      it("a try whose answer was lost counts as landed, with its one mount", async () => {
        const job = await running(await fresh());
        const lost = await prismaError("P2028");
        nextTransaction((real) => async () => {
          await real();
          throw lost;
        });
        expect(await land(job)).toBe(true);
        expect(await jobRow(job.jobId)).toMatchObject(landed(job.jobId));
        expect(await mountsOf(job.jobId)).toHaveLength(1);
        const batch = await db.generationBatch.findUniqueOrThrow({
          where: { id: job.batchId },
        });
        expect(batch.finishedAt).toBeInstanceOf(Date);
      });

      it("a try that finds the lease gone writes nothing", async () => {
        const job = await running(await fresh());
        const trouble = await prismaError("P2034");
        nextTransaction(() => async () => {
          await db.generationJob.update({
            where: { id: job.jobId },
            data: { leaseToken: "taken-over" },
          });
          throw trouble;
        });
        expect(await land(job)).toBe(false);
        expect(await jobRow(job.jobId)).toMatchObject({
          status: "running",
          outputUrl: null,
          leaseToken: "taken-over",
        });
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      const batchEnded = async (batchId: string) => {
        const batch = await db.generationBatch.findUniqueOrThrow({
          where: { id: batchId },
        });
        return batch.finishedAt !== null;
      };
      const broken = new Error("rows are down");

      it.each(["holdProject", "queueMount"] as const)(
        "any other error of the mount (%s) keeps the setting, with no second try and no mount",
        async (step) => {
          const said = vi.spyOn(console, "warn").mockImplementation(() => {});
          const tasks = await import("@/server/mount-task-repository");
          const failing = vi.spyOn(tasks, step).mockRejectedValue(broken);
          const job = await running(await fresh());
          expect(await land(job)).toBe(true);
          expect(failing).toHaveBeenCalledTimes(1);
          expect(await jobRow(job.jobId)).toMatchObject(landed(job.jobId));
          expect(await mountsOf(job.jobId)).toEqual([]);
          expect(await batchEnded(job.batchId)).toBe(true);
          expect(said.mock.calls.flat()).toContain(broken);
        },
      );

      it("a setting whose request cannot be read is kept, with no mount", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const job = await running(await fresh());
        vi.spyOn(db.generationJob, "findFirst").mockRejectedValueOnce(broken);
        expect(await land(job)).toBe(true);
        expect(await jobRow(job.jobId)).toMatchObject(landed(job.jobId));
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      it("an answer lost to any other error counts as landed, with its one mount", async () => {
        const job = await running(await fresh());
        const spy = nextTransaction((real) => async () => {
          await real();
          throw broken;
        });
        expect(await land(job)).toBe(true);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(await jobRow(job.jobId)).toMatchObject(landed(job.jobId));
        expect(await mountsOf(job.jobId)).toHaveLength(1);
        expect(await batchEnded(job.batchId)).toBe(true);
      });

      it.each(["an ordinary error", "a lock"])(
        "an answer lost to %s counts as landed, though the row could not be read right after",
        async (what) => {
          const said = unmounted();
          const job = await running(await fresh());
          const lost = what === "a lock" ? await prismaError("P2028") : broken;
          nextTransaction((real) => async () => {
            await real();
            throw lost;
          });
          vi.spyOn(db.generationJob, "findUnique").mockRejectedValueOnce(
            broken,
          );
          expect(await land(job)).toBe(true);
          expect(await mountsOf(job.jobId)).toHaveLength(1);
          expect(await batchEnded(job.batchId)).toBe(true);
          expect(said()).toEqual([]);
        },
      );

      it("an error that closing it alone meets is thrown, as it is", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const job = await running(await fresh());
        const alone = new Error("still down");
        nextTransaction(() => async () => {
          throw broken;
        });
        const spy = nextTransaction(() => async () => {
          throw alone;
        });
        await expect(land(job)).rejects.toBe(alone);
        expect(spy).toHaveBeenCalledTimes(2);
        expect(await jobRow(job.jobId)).toMatchObject({
          status: "running",
          leaseToken: job.token,
        });
      });
    });

    describe("looking again", () => {
      const unchecked = (
        projectId: string,
        request: unknown = asking,
        studio: Studio = a,
      ) =>
        settingJob(studio, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.hero",
          status: "done",
          outputUrl: SETTING_URL(`look-${projectId}`),
          marker: markerRecord("unchecked"),
          actualMicros: 61_000,
          request,
        });
      const picture = (marked = true) => ({
        bytes: Buffer.from(roomPng(marked)),
        base64: "",
        mime: "image/png",
      });
      const look = (
        projectId: string,
        fetchAsset: () => Promise<ReturnType<typeof picture>> = async () =>
          picture(),
        studio: Studio = a,
      ) =>
        recheckSetting(studio.as(studio.bob), projectId, hero, {
          fetchAsset,
          storeAsset: async (_bytes, _mime, prefix) =>
            `https://stub.local/${prefix}/again.png`,
        });

      it("a second look that finds the marker leaves the mount waiting too", async () => {
        const projectId = await fresh();
        const job = await unchecked(projectId);
        const record = await look(projectId);
        expect(record.status).toBe("found");
        expect((await jobRow(job.jobId)).marker).toEqual(record);
        const rows = await mountsOf(job.jobId);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          makerId: a.makerId,
          projectId,
          cardId: "etsy.hero",
          batchId: job.batchId,
          mode: MODE,
          status: "queued",
          attempt: 0,
        });
        // Looked at now, it is not looked at again, and has its one mount.
        await expect(look(projectId)).rejects.toThrow(
          "Kiln has already looked at this setting; make another one if it is not right.",
        );
        expect(await mountsOf(job.jobId)).toEqual(rows);
      });

      it("a mount already waiting for that setting stays the only one", async () => {
        const projectId = await fresh();
        const job = await unchecked(projectId);
        const waiting = await db.mountTask.create({
          data: {
            makerId: a.makerId,
            projectId,
            cardId: "etsy.hero",
            settingJobId: job.jobId,
            mode: MODE,
          },
        });
        expect((await look(projectId)).status).toBe("found");
        expect(await mountsOf(job.jobId)).toEqual([waiting]);
      });

      it("without the flag it leaves none", async () => {
        const projectId = await fresh();
        const job = await unchecked(projectId, settingRequest());
        const record = await look(projectId);
        expect(record.status).toBe("found");
        expect((await jobRow(job.jobId)).marker).toEqual(record);
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      it("a look that finds no marker leaves none", async () => {
        const projectId = await fresh();
        const job = await unchecked(projectId);
        const record = await look(projectId, async () => picture(false));
        expect(record.status).toBe("missing");
        expect((await jobRow(job.jobId)).marker).toEqual(record);
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      it("another studio's look leaves nothing on this one's setting", async () => {
        const projectId = await fresh(a);
        const job = await unchecked(projectId);
        await expect(look(projectId, undefined, b)).rejects.toThrow(
          "project not found",
        );
        expect((await jobRow(job.jobId)).marker).toEqual(
          markerRecord("unchecked"),
        );
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      it("the project is not held while the picture is fetched", async () => {
        const projectId = await fresh();
        const job = await unchecked(projectId);
        let asked: () => void = () => {};
        const fetching = new Promise<void>((resolve) => {
          asked = resolve;
        });
        let arrive: () => void = () => {};
        const arrived = new Promise<void>((resolve) => {
          arrive = resolve;
        });
        const looking = go(
          look(projectId, async () => {
            asked();
            await arrived;
            return picture();
          }),
        );
        try {
          await Promise.race([fetching, looking]);
          // The look's session, by the studio's lock it holds until it ends.
          const [looker] = await db.$queryRaw<{ pid: number }[]>`
            SELECT "pid"::int AS "pid" FROM pg_locks
            WHERE "locktype" = 'advisory' AND "granted"
              AND (("classid"::bigint << 32) | "objid"::bigint)
                = hashtextextended(${`setting-look:${a.makerId}`}, 0)`;
          expect(
            await endsWithoutWaitingFor(looker.pid, go(remove(projectId))),
          ).toEqual({ value: undefined });
        } finally {
          arrive();
        }
        // The look goes on, and lands on the setting its project left behind.
        expect(await looking).toMatchObject({ value: { status: "found" } });
        expect(await jobRow(job.jobId)).toMatchObject({
          projectId: null,
          marker: { status: "found" },
          actualMicros: 61_000,
        });
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      it("the project deleted first: the look waits, then ends well with no mount", async () => {
        const projectId = await fresh();
        const job = await unchecked(projectId);
        let deleting: Promise<Outcome<void>> | undefined;
        let looking: ReturnType<typeof go<unknown>> | undefined;
        await whileHeld(holdHero(projectId), async (held) => {
          deleting = go(remove(projectId));
          const deleter = await seenWaiting(held.pid, /"Project"/, deleting);
          looking = go(look(projectId));
          await seenWaiting(deleter.pid, LANDING_AT_PROJECT, looking);
          expect(await jobIsFree(job.jobId)).toBe(true);
          await held.release();
        });
        expect(await deleting).toEqual({ value: undefined });
        expect(await looking).toMatchObject({ value: { status: "found" } });
        expect(await jobRow(job.jobId)).toMatchObject({
          status: "done",
          projectId: null,
          marker: { status: "found" },
          actualMicros: 61_000,
        });
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      it("the look first: the deletion waits, then takes the waiting mount with it", async () => {
        const projectId = await fresh();
        const job = await unchecked(projectId);
        let deleting: Promise<Outcome<void>> | undefined;
        let looking: ReturnType<typeof go<unknown>> | undefined;
        await whileHeld(holdItsMount(job.jobId), async (held) => {
          looking = go(look(projectId));
          const looker = await seenWaiting(held.pid, AT_ITS_MOUNT, looking);
          // The marker and the mount land together: neither shows yet.
          expect((await jobRow(job.jobId)).marker).toEqual(
            markerRecord("unchecked"),
          );
          deleting = go(remove(projectId));
          await seenWaiting(looker.pid, DELETION_AT_PROJECT, deleting);
          await held.undo();
        });
        expect(await looking).toMatchObject({ value: { status: "found" } });
        expect(await deleting).toEqual({ value: undefined });
        expect(await jobRow(job.jobId)).toMatchObject({
          status: "done",
          projectId: null,
          marker: { status: "found" },
          actualMicros: 61_000,
        });
        expect(await mountsOf(job.jobId)).toEqual([]);
      });

      it("a save under way does not hold the look back", async () => {
        const projectId = await fresh();
        const job = await unchecked(projectId);
        const save = await autosave(projectId);
        let saving: Promise<Outcome<string>> | undefined;
        await whileHeld(holdHero(projectId), async (held) => {
          saving = go(save());
          const saver = await seenWaiting(held.pid, /"Card"/, saving);
          expect(
            await endsWithoutWaitingFor(saver.pid, go(look(projectId))),
          ).toMatchObject({ value: { status: "found" } });
          expect((await seenWaiting(held.pid, /"Card"/, saving)).since).toBe(
            saver.since,
          );
          expect(await mountsOf(job.jobId)).toHaveLength(1);
          await held.release();
        });
        expect(await saving).toEqual({ value: projectId });
        expect(await mountsOf(job.jobId)).toHaveLength(1);
      });

      it("a look under way does not hold the save back", async () => {
        const projectId = await fresh();
        const job = await unchecked(projectId);
        const save = await autosave(projectId);
        let looking: ReturnType<typeof go<unknown>> | undefined;
        await whileHeld(holdItsMount(job.jobId), async (held) => {
          looking = go(look(projectId));
          const looker = await seenWaiting(held.pid, AT_ITS_MOUNT, looking);
          expect(await endsWithoutWaitingFor(looker.pid, go(save()))).toEqual({
            value: projectId,
          });
          await held.undo();
        });
        expect(await looking).toMatchObject({ value: { status: "found" } });
        expect(await mountsOf(job.jobId)).toHaveLength(1);
      });

      it("a lock that fails writes neither the marker nor a mount, and says to try again", async () => {
        const projectId = await fresh();
        const job = await unchecked(projectId);
        await whileHeld(holdProject(projectId), async (held) => {
          const looking = go(look(projectId));
          await seenWaiting(held.pid, LANDING_AT_PROJECT, looking);
          const refused = await looking;
          if (!("error" in refused)) throw new Error("it was not refused");
          expect(refused.error).toBeInstanceOf(SettingRefusal);
          expect((refused.error as Error).message).toBe(COULD_NOT_FINISH);
          expect((await jobRow(job.jobId)).marker).toEqual(
            markerRecord("unchecked"),
          );
          expect(await mountsOf(job.jobId)).toEqual([]);
        });
        // And trying again works.
        expect((await look(projectId)).status).toBe("found");
        expect(await mountsOf(job.jobId)).toHaveLength(1);
      });
    });
  },
);
