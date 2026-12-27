import type { Prisma } from "@prisma/client";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { SceneMarker } from "@/domain/scene-marker";
import {
  type ComposedFrame,
  composedFrame,
  mountTaskRow,
  platePhoto,
  type Shelf,
} from "@/server/__tests__/fixtures/mount-project";
import {
  closeSettingStudio,
  SETTING_URL,
  settingJob,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";
import type { MountDeps, MountOutcome } from "@/server/mount-repository";
import type { ClaimedMount, MountSkip } from "@/server/mount-task-repository";

// The mounts Kiln makes by itself, on the settings that asked for one,
// against the throwaway Postgres (see isolation.db.test.ts): studios of their
// own, rows in modes of the test's own that no other worker claims. The fetch
// and the store are handed in; the composing is real. What changes while a
// mount waits is changed as the board changes it. Nothing is paid.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

const reached = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/providers/registry", async (original) => {
  const real = await original<typeof import("@/providers/registry")>();
  const refuse = () => {
    reached.calls++;
    throw new Error("a provider was reached");
  };
  return {
    ...real,
    getImageProvider: refuse,
    getVideoProvider: refuse,
    getVisionProvider: refuse,
  };
});

// Cut-outs can be switched off on this Kiln.
const cutouts = vi.hoisted(() => ({ off: false }));
vi.mock("@/server/cutout/mode", async (original) => {
  const real = await original<typeof import("@/server/cutout/mode")>();
  return {
    ...real,
    cutoutMode: () => (cutouts.off ? "off" : real.cutoutMode()),
    currentSegmenterId: () => (cutouts.off ? null : real.currentSegmenterId()),
  };
});

const HERO = { destinationId: "etsy", slotKey: "hero" };
const FIRST = {
  nudge: { dx: 0, dy: 0, size: 0 },
  front: "nothing" as const,
  light: "matched" as const,
};
const NUDGED = {
  nudge: { dx: 0.06, dy: -0.02, size: 0.04 },
  front: "nothing" as const,
  light: "photo" as const,
};

const mounts = () => import("@/server/mount-repository");
const tasks = () => import("@/server/mount-task-repository");

describe.skipIf(!enabled)(
  "a setting that waits for its mount (database)",
  { timeout: 60_000 },
  async () => {
    const { db } = await import("@/lib/db");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const { readMountRecord } = await import("@/domain/mount");
    const { ProjectPlan } = await import("@/domain/plan");
    const { currentSegmenterId } = await import("@/server/cutout/mode");
    const projects = await import("@/server/project-repository");

    const stamp = Date.now();
    const MODE = `mount-waiting-${stamp}`;
    const studios: Studio[] = [];
    let a: Studio;
    let b: Studio;

    const shelf: Shelf = new Map();
    const fetchAsset = vi.fn(async (url: string) => {
      const bytes = shelf.get(url);
      if (!bytes) throw new Error(`nothing stored at ${url}`);
      return { bytes: Buffer.from(bytes), base64: "", mime: "image/png" };
    });
    let stored = 0;
    const address = () => `https://stub.local/mounts/${stamp}-${++stored}.png`;
    const storeAsset = vi.fn(
      async (_bytes: Uint8Array, _mime: string, _prefix: string) => address(),
    );
    const deps = () => ({ fetchAsset, storeAsset });

    const plate = platePhoto({
      width: 1100,
      height: 700,
      plate: { x: 50, y: 50, w: 1000, h: 600 },
    });

    let made = 0;
    // A composed frame of studio A (or the one given), each in a mode of its
    // own unless the case shares one.
    const frame = (
      over: Partial<Parameters<typeof composedFrame>[2]> = {},
      studio: Studio = a,
    ): Promise<ComposedFrame> => {
      const tag = `${stamp}-${++made}`;
      return composedFrame(studio, shelf, {
        tag,
        mode: `${MODE}-${made}`,
        plate,
        segmenter: currentSegmenterId() ?? "fake",
        ...over,
      });
    };
    // The same with its mount already claimed, as the loop holds it.
    async function claimedFrame(
      over: Parameters<typeof frame>[0] = {},
    ): Promise<{ f: ComposedFrame; task: ClaimedMount }> {
      const f = await frame(over);
      return { f, task: await mountTaskRow(a, f, "running") };
    }
    const lay = async (task: ClaimedMount, over: MountDeps = {}) =>
      (await mounts()).mountWaitingSetting({ id: task.makerId }, task, {
        ...deps(),
        ...over,
      });

    const taskOf = (id: string) => db.mountTask.findUnique({ where: { id } });
    const tasksOf = (projectId: string) =>
      db.mountTask.findMany({ where: { projectId } });
    const rowsOf = (projectId: string) =>
      db.productMount.findMany({
        where: { projectId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
    const heroCard = (projectId: string) =>
      db.card.findUniqueOrThrow({
        where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
        select: { outputs: true, status: true, vectorUrl: true },
      });
    const heroSlot = async (projectId: string) =>
      ProjectPlan.parse(
        (await db.project.findUniqueOrThrow({ where: { id: projectId } })).plan,
      )
        .destinations.find((d) => d.destinationId === "etsy")
        ?.slots.find((s) => s.key === "hero");
    // All a mount may write of a project, its own row aside.
    const written = async (projectId: string) => ({
      mounts: await rowsOf(projectId),
      card: await heroCard(projectId),
    });

    // Until the row reads as asked, on the test's own clock: a loop's work
    // against a real database has no promise to wait for.
    async function until(check: () => Promise<boolean>, what: string) {
      const deadline = Date.now() + 20_000;
      while (!(await check())) {
        if (Date.now() > deadline) throw new Error(`never: ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }

    beforeAll(async () => {
      a = await openStudio(`mntw-a-${stamp}`);
      studios.push(a);
      b = await openStudio(`mntw-b-${stamp}`);
      studios.push(b);
    });
    afterAll(async () => {
      for (const studio of studios) await closeSettingStudio(studio);
    });
    beforeEach(() => {
      fetchAsset.mockClear();
      storeAsset.mockReset();
      storeAsset.mockImplementation(async () => address());
      reached.calls = 0;
      cutouts.off = false;
    });

    describe("what it writes", () => {
      it("it writes the same record a click writes, field by field, and the row ends done", async () => {
        const { mountProduct } = await mounts();
        const { f, task } = await claimedFrame();
        await db.card.update({
          where: {
            projectId_cardId: { projectId: f.projectId, cardId: "etsy.hero" },
          },
          data: { vectorUrl: "https://stub.local/v.svg" },
        });
        const outcome = await lay(task);
        const [own] = await rowsOf(f.projectId);
        expect(outcome).toEqual({ kind: "mounted", outputUrl: own.outputUrl });
        const card = await heroCard(f.projectId);
        expect(card).toEqual({
          outputs: [own.outputUrl],
          status: "done",
          vectorUrl: null,
        });
        const [, mime, prefix] = storeAsset.mock.calls[0];
        expect([mime, prefix]).toEqual(["image/png", "mounts"]);
        expect(await taskOf(task.id)).toMatchObject({
          status: "done",
          reason: null,
          attempt: 1,
          leaseToken: null,
          leaseUntil: null,
          finishedAt: expect.any(Date),
        });

        // The same setting, mounted by a click with the same choices.
        await mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps());
        const [, click] = await rowsOf(f.projectId);
        const bare = (row: typeof own) => {
          const {
            id: _id,
            outputUrl: _url,
            createdAt: _at,
            record,
            ...rest
          } = row;
          const { mountedAt, ...kept } = record as Record<string, unknown>;
          expect(Number.isNaN(Date.parse(String(mountedAt)))).toBe(false);
          return { ...rest, record: kept };
        };
        expect(bare(own)).toEqual(bare(click));
        expect(own).toMatchObject({
          makerId: a.makerId,
          projectId: f.projectId,
          cardId: "etsy.hero",
          settingJobId: f.settingJobId,
          cutoutId: f.cutoutId,
        });
        // The two pictures are the same too.
        const [mine, theirs] = storeAsset.mock.calls.map((call) => call[0]);
        expect(Buffer.from(mine).equals(Buffer.from(theirs))).toBe(true);
        expect(readMountRecord(own.record)).not.toBeNull();
      });

      it("it mounts with the first choices, whatever the last mount's nudges were", async () => {
        const { mountProduct, lastMount } = await mounts();
        const f = await frame();
        await mountProduct(a.as(a.ana), f.projectId, HERO, NUDGED, deps());
        // A newer setting lands and asks for its mount.
        const newer = await settingJob(a, {
          mode: f.mode,
          projectId: f.projectId,
          cardId: "setting:etsy.hero",
          status: "done",
          outputUrl: f.settingUrl,
          marker: f.marker as unknown as Prisma.InputJsonValue,
          finishedAt: new Date(),
        });
        const task = await mountTaskRow(
          a,
          { ...f, settingJobId: newer.jobId },
          "running",
        );
        expect((await lay(task)).kind).toBe("mounted");
        const last = await lastMount(a.as(a.bob), f.projectId, "etsy.hero");
        expect(last?.settingJobId).toBe(newer.jobId);
        expect(last?.choices).toEqual(FIRST);
        expect((await heroCard(f.projectId)).outputs).toEqual([
          last?.outputUrl,
        ]);
      });

      it("with no provider key and the person who bought the setting gone from the studio, it still lands, free", async () => {
        const { f, task } = await claimedFrame({ memberId: a.carla.memberId });
        await db.member.delete({ where: { id: a.carla.memberId } });
        expect(
          await db.providerKey.count({ where: { makerId: a.makerId } }),
        ).toBe(0);
        const jobs = () =>
          db.generationJob.findMany({ where: { projectId: f.projectId } });
        const batches = () =>
          db.generationBatch.count({ where: { projectId: f.projectId } });
        const [jobsBefore, batchesBefore] = [await jobs(), await batches()];
        expect((await lay(task)).kind).toBe("mounted");
        expect(await rowsOf(f.projectId)).toHaveLength(1);
        expect(await jobs()).toEqual(jobsBefore);
        expect(await batches()).toBe(batchesBefore);
        expect(reached.calls).toBe(0);
      });

      it("the take waits for review: Kiln approves nothing, and it takes the place of one not approved", async () => {
        const { projectFrames } = await import("@/server/project-frames");
        const { f, task } = await claimedFrame({
          take: `https://stub.local/cards/drawn-${stamp}.png`,
        });
        const outcome = await lay(task);
        if (outcome.kind !== "mounted") throw new Error(outcome.kind);
        const slot = await heroSlot(f.projectId);
        expect(slot?.approvedOutput).toBeUndefined();
        expect(slot?.deliveredAt).toBeUndefined();
        const hero = (
          await projectFrames(a.as(a.bob), f.projectId)
        )?.frames.find((one) => one.frame === "etsy.hero");
        expect(hero).toMatchObject({
          state: "to-review",
          approvable: true,
          output: outcome.outputUrl,
        });
      });
    });

    describe("what changed while it waited", () => {
      interface Change {
        code: MountSkip;
        what: string;
        // What the frame starts with.
        over?: Parameters<typeof frame>[0];
        change(f: ComposedFrame): Promise<unknown>;
      }
      const old = () => `https://stub.local/cards/old-${stamp}.png`;

      const approve = (f: ComposedFrame) =>
        projects.setSlotApproval(a.as(a.ana), f.projectId, HERO, true);

      const CHANGES: Change[] = [
        {
          code: "dial",
          what: "the frame is set to Generated",
          change: async (f) => {
            const { setFrameRealism } = await import("@/server/frame-realism");
            await setFrameRealism(a.as(a.bob), {
              projectId: f.projectId,
              ...HERO,
              realism: "generated",
              everywhere: false,
            });
          },
        },
        {
          code: "off",
          what: "the frame is switched off",
          change: (f) =>
            projects.setSlotOff(a.as(a.ana), f.projectId, HERO, true),
        },
        {
          code: "newer",
          what: "a newer setting finishes",
          change: async (f) => {
            const { completeJob } = await import(
              "@/server/generation-repository"
            );
            const newer = await settingJob(a, {
              mode: f.mode,
              projectId: f.projectId,
              cardId: "setting:etsy.hero",
              status: "running",
            });
            const landed = await completeJob(
              newer.jobId,
              newer.token,
              SETTING_URL(`newer-${f.projectId}`),
              null,
              undefined,
              f.marker,
            );
            expect(landed).toBe(true);
          },
        },
        {
          code: "mounted",
          what: "someone mounts the same setting by hand",
          change: async (f) => {
            const { mountProduct } = await mounts();
            await mountProduct(a.as(a.ana), f.projectId, HERO, NUDGED, {
              fetchAsset,
              storeAsset: async () => address(),
            });
          },
        },
        {
          code: "approved",
          what: "the take on show is approved",
          over: { take: old() },
          change: approve,
        },
        {
          code: "approved",
          what: "the take on show is approved and delivered",
          over: { take: old() },
          change: async (f) => {
            await approve(f);
            await projects.setDelivered(
              a.as(a.ana),
              f.projectId,
              "etsy",
              [{ key: "hero", approvedOutput: old() }],
              new Date().toISOString(),
            );
          },
        },
        {
          code: "cutout",
          what: "the product's photo is replaced",
          change: async (f) => {
            const { getProduct, updateProduct } = await import(
              "@/server/product-repository"
            );
            const maker = a.as(a.ana);
            const product = await getProduct(maker, f.productId);
            if (!product) throw new Error("no product");
            await updateProduct(maker, f.productId, {
              ...product,
              source: { kind: "photo", assetUrl: `${f.photoUrl}?replaced` },
            });
          },
        },
        {
          code: "cutout",
          what: "cut-outs are switched off on this Kiln",
          change: async () => {
            cutouts.off = true;
          },
        },
        {
          code: "refused",
          what: "the product's size changes and the project takes it",
          change: async (f) => {
            const { getProduct, updateProduct } = await import(
              "@/server/product-repository"
            );
            const { productUnderstanding } = await import(
              "@/domain/product-understanding"
            );
            const maker = a.as(a.ana);
            const product = await getProduct(maker, f.productId);
            const loaded = await projects.loadProjectBoard(maker, f.projectId);
            if (!product || !loaded) throw new Error("no product");
            const { product: resized } = await updateProduct(
              maker,
              f.productId,
              { ...product, dimensions: { ...product.dimensions, w: 7 } },
            );
            await projects.refreshProjectProduct(maker, f.projectId, {
              product: resized,
              understanding: productUnderstanding(resized),
              master: null,
              cards: loaded.board.cards,
            });
          },
        },
        {
          code: "busy",
          what: "a drawn take of the frame is in the queue",
          change: (f) =>
            settingJob(a, {
              mode: f.mode,
              projectId: f.projectId,
              cardId: "etsy.hero",
              status: "queued",
            }),
        },
      ];

      async function ended(task: ClaimedMount, code: MountSkip) {
        expect(await taskOf(task.id)).toMatchObject({
          status: "skipped",
          reason: code,
          attempt: 1,
          leaseToken: null,
          leaseUntil: null,
          finishedAt: expect.any(Date),
        });
      }

      it.each(CHANGES)(
        "$what before it starts: nothing is fetched and the row ends as $code",
        async ({ code, over, change }) => {
          const { f, task } = await claimedFrame(over);
          await change(f);
          const before = await written(f.projectId);
          fetchAsset.mockClear();
          storeAsset.mockClear();

          expect(await lay(task)).toEqual({ kind: "skipped", code });
          expect(fetchAsset).not.toHaveBeenCalled();
          expect(storeAsset).not.toHaveBeenCalled();
          expect(await written(f.projectId)).toEqual(before);
          await ended(task, code);
        },
      );

      it.each(CHANGES)(
        "$what while its picture is stored: no take and no mount are written, and the row ends as $code",
        async ({ code, over, change }) => {
          const { f, task } = await claimedFrame(over);
          let before: Awaited<ReturnType<typeof written>> | null = null;
          const storing = vi.fn(async () => {
            await change(f);
            before = await written(f.projectId);
            return address();
          });

          expect(await lay(task, { storeAsset: storing })).toEqual({
            kind: "skipped",
            code,
          });
          expect(storing).toHaveBeenCalledOnce();
          expect(before).not.toBeNull();
          expect(await written(f.projectId)).toEqual(before);
          await ended(task, code);
        },
      );

      it("a marker that cannot take the photo, or a cut-out that is not done, ends it before anything is fetched", async () => {
        const skewed = (m: SceneMarker): SceneMarker => {
          if (!m.found) throw new Error("no marker");
          const { tl, tr, br, bl } = m.found.corners;
          return {
            ...m,
            found: {
              ...m.found,
              corners: {
                tl,
                tr,
                br: [br[0] - 7, br[1]],
                bl: [bl[0] + 7, bl[1]],
              },
            },
          };
        };
        for (const [over, code] of [
          [{ marker: skewed }, "refused"],
          [{ cutout: "none" }, "cutout"],
          [{ cutout: "running" }, "cutout"],
          [{ cutout: "failed" }, "cutout"],
          [{ segmenter: "birefnet-lite@older" }, "cutout"],
        ] as const) {
          const { task } = await claimedFrame(over);
          expect(await lay(task)).toEqual({ kind: "skipped", code });
          await ended(task, code);
        }
        expect(fetchAsset).not.toHaveBeenCalled();
      });

      it("an approval not yet saved when the take is to be written is waited for, and it stays", async () => {
        const take = old();
        const { f, task } = await claimedFrame({ take });
        const plan = (
          await db.project.findUniqueOrThrow({ where: { id: f.projectId } })
        ).plan as unknown as {
          destinations: { destinationId: string; slots: { key: string }[] }[];
        };
        const approved = {
          ...plan,
          destinations: plan.destinations.map((d) => ({
            ...d,
            slots: d.slots.map((s) =>
              d.destinationId === "etsy" && s.key === "hero"
                ? { ...s, approvedOutput: take }
                : s,
            ),
          })),
        } as unknown as Prisma.InputJsonValue;
        let run: Promise<unknown> = Promise.resolve();
        await db.$transaction(
          async (tx) => {
            await tx.$queryRaw`
              SELECT "id" FROM "Project" WHERE "id" = ${f.projectId}
              FOR UPDATE`;
            await tx.project.update({
              where: { id: f.projectId },
              data: { plan: approved },
            });
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`
              SELECT pg_backend_pid()::int AS "pid"`;
            run = lay(task);
            run.catch(() => {});
            await until(async () => {
              const blocked = await db.$queryRaw<{ query: string }[]>`
                SELECT "query" FROM pg_stat_activity
                WHERE ${pid}::int = ANY(pg_blocking_pids("pid"))`;
              return blocked.some((one) => /FROM "Project"/.test(one.query));
            }, "the mount waits for the project's row");
          },
          { timeout: 30_000 },
        );
        expect(await run).toEqual({ kind: "skipped", code: "approved" });
        expect(await rowsOf(f.projectId)).toEqual([]);
        expect((await heroCard(f.projectId)).outputs).toEqual([take]);
        await ended(task, "approved");
      });
    });

    describe("a mount that is no longer the loop's", () => {
      it("a loop whose lease ended writes nothing: the row is the one's that holds it now", async () => {
        const { claimMount, requeueExpiredMounts } = await tasks();
        const { f, task } = await claimedFrame();
        const before = await written(f.projectId);
        let now: ClaimedMount | null = null;
        const storing = vi.fn(async () => {
          await db.mountTask.update({
            where: { id: task.id },
            data: { leaseUntil: new Date(Date.now() - 3_600_000) },
          });
          expect(await requeueExpiredMounts(f.mode as never)).toBe(1);
          now = await claimMount(f.mode as never, 120, []);
          return address();
        });
        expect(await lay(task, { storeAsset: storing })).toEqual({
          kind: "lost",
        });
        expect(await written(f.projectId)).toEqual(before);
        const holder = now as ClaimedMount | null;
        expect(holder?.id).toBe(task.id);
        expect(holder?.leaseToken).not.toBe(task.leaseToken);
        expect(await taskOf(task.id)).toMatchObject({
          status: "running",
          attempt: 2,
          leaseToken: holder?.leaseToken,
        });
        // The one that holds it lands it, once.
        if (!holder) throw new Error("not claimed");
        expect((await lay(holder)).kind).toBe("mounted");
        expect(await rowsOf(f.projectId)).toHaveLength(1);
      });

      it("a project deleted while it mounts takes the row with it, and nothing is written", async () => {
        const { f, task } = await claimedFrame();
        const storing = vi.fn(async () => {
          await projects.deleteProject(a.as(a.ana), f.projectId);
          return address();
        });
        expect(await lay(task, { storeAsset: storing })).toEqual({
          kind: "lost",
        });
        expect(await taskOf(task.id)).toBeNull();
        expect(await rowsOf(f.projectId)).toEqual([]);
        expect(
          await db.generationJob.findUniqueOrThrow({
            where: { id: f.settingJobId },
          }),
        ).toMatchObject({ status: "done", projectId: null });
      });

      it("another studio's row mounts nothing", async () => {
        const { f, task } = await claimedFrame();
        const before = await written(f.projectId);
        const { mountWaitingSetting } = await mounts();
        await mountWaitingSetting({ id: b.makerId }, task, deps()).then(
          (outcome: MountOutcome) => expect(outcome.kind).not.toBe("mounted"),
          () => {},
        );
        expect(fetchAsset).not.toHaveBeenCalled();
        expect(await written(f.projectId)).toEqual(before);
        expect(
          await db.productMount.count({ where: { makerId: b.makerId } }),
        ).toBe(0);
      });
    });

    describe("a mount that fails", () => {
      const holding = async (task: ClaimedMount) =>
        expect(await taskOf(task.id)).toMatchObject({
          status: "running",
          reason: null,
          attempt: 1,
          leaseToken: task.leaseToken,
          finishedAt: null,
        });

      it("a fetch, a pass or a store that fails is the loop's to try again: nothing is written and the row is still held", async () => {
        const { f, task } = await claimedFrame();
        const before = await written(f.projectId);
        const down = vi.fn(async (): Promise<never> => {
          throw new Error("storage down");
        });
        await expect(lay(task, { fetchAsset: down })).rejects.toThrow();
        // The pass sees its clock run past its deadline.
        let t = Date.now();
        await expect(lay(task, { now: () => (t += 30_000) })).rejects.toThrow();
        expect(storeAsset).not.toHaveBeenCalled();
        await expect(lay(task, { storeAsset: down })).rejects.toThrow();
        // Once for the fetch, three times for the store.
        expect(down).toHaveBeenCalledTimes(4);
        expect(await written(f.projectId)).toEqual(before);
        await holding(task);

        expect((await lay(task)).kind).toBe("mounted");
        expect(await rowsOf(f.projectId)).toHaveLength(1);
      });

      it("told to stop, it stops between two pieces: at most the one in hand is finished, and nothing is written", async () => {
        const { f, task } = await claimedFrame();
        const before = await written(f.projectId);
        const stopping = (after: "fetch" | "store") => {
          const stop = new AbortController();
          return {
            signal: stop.signal,
            fetchAsset: vi.fn(async (url: string) => {
              const got = await fetchAsset(url);
              if (after === "fetch") stop.abort();
              return got;
            }),
            storeAsset: vi.fn(async () => {
              stop.abort();
              return address();
            }),
          };
        };
        const early = stopping("fetch");
        await lay(task, early).catch(() => {});
        expect(early.fetchAsset).toHaveBeenCalledOnce();
        expect(early.storeAsset).not.toHaveBeenCalled();
        const late = stopping("store");
        await lay(task, late).catch(() => {});
        expect(late.storeAsset).toHaveBeenCalledOnce();
        expect(await written(f.projectId)).toEqual(before);
        await holding(task);
      });
    });

    describe("the loop over the real queue", () => {
      // The loop as the server builds it, over the rows of one mode.
      async function realLoop(mode: string) {
        const { createMountLoop } = await import("@/server/mount-worker");
        const { mountWaitingSetting } = await mounts();
        const guards = await import("@/server/mount-guards");
        const repo = await tasks();
        const log = vi.fn((_message: string, _error?: unknown) => {});
        const loop = createMountLoop({
          mode: mode as never,
          leaseSec: 120,
          renewMs: 30_000,
          sweepMs: 20_000,
          timeoutMs: 120_000,
          claimMount: repo.claimMount,
          renewMountLease: repo.renewMountLease,
          giveBackMount: repo.giveBackMount,
          failMount: repo.failMount,
          requeueExpiredMounts: repo.requeueExpiredMounts,
          mountWaitingSetting: (
            maker: { id: string },
            task: ClaimedMount,
            options?: { signal?: AbortSignal },
          ) => mountWaitingSetting(maker, task, { ...deps(), ...options }),
          takeMountGuard: guards.takeMountGuard,
          mountingMakers: guards.mountingMakers,
          serverFull: guards.serverFull,
          log,
        });
        return { loop, log };
      }

      it("a setting that lands is mounted", async () => {
        const { completeJob } = await import("@/server/generation-repository");
        const f = await frame({ setting: "running" });
        const { loop, log } = await realLoop(f.mode);
        try {
          expect(
            await completeJob(
              f.settingJobId,
              f.settingToken,
              f.settingUrl,
              null,
              undefined,
              f.marker,
            ),
          ).toBe(true);
          expect(await tasksOf(f.projectId)).toMatchObject([
            { status: "queued", settingJobId: f.settingJobId },
          ]);
          loop.wake();
          await loop.idle();
          const [row] = await rowsOf(f.projectId);
          expect(row).toMatchObject({
            makerId: a.makerId,
            settingJobId: f.settingJobId,
          });
          expect((await heroCard(f.projectId)).outputs).toEqual([
            row.outputUrl,
          ]);
          expect(await tasksOf(f.projectId)).toMatchObject([
            { status: "done", attempt: 1 },
          ]);
          // Once per setting: another look finds nothing.
          loop.wake();
          await loop.idle();
          expect(await rowsOf(f.projectId)).toHaveLength(1);
          expect(log).not.toHaveBeenCalled();
        } finally {
          loop.stop();
        }
      });

      it("a row left by a server that died is taken by the next sweep", async () => {
        const f = await frame();
        const left = await mountTaskRow(
          a,
          f,
          "running",
          new Date(Date.now() - 3_600_000),
        );
        // Only the sweep's own clock is the test's: the database's answers
        // still come in real time.
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        const { loop } = await realLoop(f.mode);
        try {
          loop.wake();
          await loop.idle();
          expect(await taskOf(left.id)).toMatchObject({ status: "running" });

          vi.advanceTimersByTime(20_000);
          await until(
            async () => (await taskOf(left.id))?.status === "done",
            "the row is mounted",
          );
          await loop.idle();
          expect(await taskOf(left.id)).toMatchObject({ attempt: 2 });
          const rows = await rowsOf(f.projectId);
          expect(rows).toHaveLength(1);
          expect((await heroCard(f.projectId)).outputs).toEqual([
            rows[0].outputUrl,
          ]);
        } finally {
          loop.stop();
          vi.useRealTimers();
        }
      });

      it("a cancelled setting leaves nothing to mount; a cancel does not reach a mount that waits", async () => {
        const { cancelBatch } = await import("@/server/generation-repository");
        const queued = await frame({ setting: "queued" });
        expect(await cancelBatch(a.makerId, queued.batchId)).toBe(1);
        expect(await tasksOf(queued.projectId)).toEqual([]);

        const f = await frame();
        const task = await mountTaskRow(a, f, "queued");
        const before = await taskOf(task.id);
        expect(await cancelBatch(a.makerId, f.batchId)).toBe(0);
        expect(await taskOf(task.id)).toEqual(before);
        const { loop } = await realLoop(f.mode);
        try {
          loop.wake();
          await loop.idle();
          expect(await taskOf(task.id)).toMatchObject({ status: "done" });
          expect(await rowsOf(f.projectId)).toHaveLength(1);
        } finally {
          loop.stop();
        }
      });
    });
  },
);
