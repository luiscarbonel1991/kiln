import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cutPhoto,
  type Outcome,
  outcome,
  seenWaiting,
  whileHeld,
} from "@/server/__tests__/fixtures/mount-tasks";
import {
  savedPlan,
  saveRealism,
  withRealism,
} from "@/server/__tests__/fixtures/realism-project";
import {
  closeSettingStudio,
  type MARKER_ASK,
  markerRecord,
  plannedProject,
  productlessProject,
  SETTING_URL,
  settingJob,
  settingProduct,
  settingRequest,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";

// A frame's setting through the queue, against the throwaway Postgres (see
// project-repository.db.test.ts): its own studios (an owner, Ana, and a
// member, Bob), a mode no worker claims, and no worker started. Every count
// is scoped to the rows this file makes.
const keys = vi.hoisted(() => ({ present: true }));
vi.mock("@/providers/keys", async (original) => ({
  ...(await original<typeof import("@/providers/keys")>()),
  hasProviderKey: () => keys.present,
}));
// Live while the database client is made, then a mode no worker claims.
const mode = vi.hoisted(() => ({ current: "live" }));
vi.mock("@/providers/mode", async (original) => ({
  ...(await original<typeof import("@/providers/mode")>()),
  providerMode: () => mode.current,
}));
vi.mock("@/server/generation-worker", async (original) => ({
  ...(await original<typeof import("@/server/generation-worker")>()),
  createWorker: () => ({
    wake: () => {},
    stop: () => {},
    active: () => 0,
    idle: async () => {},
  }),
}));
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

const MODE = "setting-queue-test";
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

describe.skipIf(!enabled)(
  "a frame's setting in the queue (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const repo = await import("@/server/generation-repository");
    const queue = await import("@/server/generation-queue");
    const projects = await import("@/server/project-repository");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const { toMicros } = await import("@/domain/generation-cost");
    const { roleRoute, takeEstimate } = await import("@/domain/model-routing");
    const { getMakerRoutes } = await import("@/server/maker-repository");
    const { KNOBS } = await import("@/domain/scene-knobs");
    const { composedCardIds, ProjectPlan, withSlotTuning } = await import(
      "@/domain/plan"
    );
    const { frameSettings } = await import("@/server/setting-view");
    mode.current = MODE;

    let a: Studio;
    let b: Studio;
    const stamp = Date.now();
    const hero = { destinationId: "etsy", slotKey: "hero" };

    beforeAll(async () => {
      a = await openStudio(`setq-a-${stamp}`);
      b = await openStudio(`setq-b-${stamp}`);
    });
    afterAll(async () => {
      await closeSettingStudio(a);
      await closeSettingStudio(b);
    });

    let sku = 0;
    const fresh = async (studio: Studio = a) => {
      const product = await settingProduct(studio, `SETQ-${stamp}-${++sku}`);
      return { product, projectId: await plannedProject(studio, product) };
    };
    const jobsOf = (projectId: string) =>
      db.generationJob.findMany({
        where: { projectId },
        orderBy: { createdAt: "asc" },
      });
    const imageRequest = {
      kind: "image" as const,
      masterAssetUrl: "https://stub.local/plaque.png",
      prompt: "a scene",
      imageInputs: [],
      negative: "",
      model: {
        provider: "openai" as const,
        model: "gpt-image-2",
        aspect: "1:1",
        guidance: 7.5,
        strength: 0.65,
      },
    };
    type Seen = { mounts: boolean; ended: string | null };
    const batch = (
      projectId: string,
      cardId: string,
      request: unknown,
      seen?: Seen,
    ) =>
      repo.enqueueBatch({
        makerId: a.makerId,
        projectId,
        mode: MODE as "live",
        model: "openai gpt-image-2 medium 2K",
        jobs: [
          {
            cardId,
            request: request as Parameters<
              typeof repo.enqueueBatch
            >[0]["jobs"][number]["request"],
            estimateMicros: 70_000,
            seen,
          },
        ],
      });
    const asked = (studio: Studio, person = studio.ana) => studio.as(person);
    // What a page opened now shows of a frame: that Kiln mounts its setting,
    // and when its latest one ended.
    const pageOf = async (
      studio: Studio,
      projectId: string,
      slot = hero,
    ): Promise<Seen> => {
      const frame = `${slot.destinationId}.${slot.slotKey}`;
      const row = await db.project.findUnique({ where: { id: projectId } });
      const plan = ProjectPlan.safeParse(row?.plan);
      const settings = await frameSettings(asked(studio), projectId);
      return {
        mounts: plan.success && composedCardIds(plan.data).includes(frame),
        ended: settings[frame]?.ended ?? null,
      };
    };
    // The button pressed on a page just opened, or on the one given.
    const make = async (
      studio: Studio,
      projectId: string,
      slot = hero,
      shownMaxMicros = 10_000_000,
      person = studio.ana,
      page?: Seen,
    ) =>
      queue.enqueueSetting(asked(studio, person), {
        projectId,
        ...slot,
        shownMaxMicros,
        ...(page ?? (await pageOf(studio, projectId, slot))),
      });

    // The hero's setting asked for while another connection holds the
    // project's row with its dial turned and not yet committed: the queue is
    // seen waiting, then the dial commits. How the queue answered.
    const askedWhileTurned = async (
      projectId: string,
      to: "composed" | "generated",
      seen?: Seen,
    ): Promise<Outcome<{ queued: number }>> => {
      const turned = withRealism(await savedPlan(projectId), {
        frames: { "etsy.hero": to },
      });
      return whileHeld(
        async (tx) => {
          await tx.$queryRaw`
            SELECT "id" FROM "Project"
            WHERE "id" = ${projectId} FOR UPDATE`;
          await tx.project.update({
            where: { id: projectId },
            data: { plan: turned as unknown as object },
          });
        },
        async (held) => {
          const asked = outcome(
            batch(projectId, "setting:etsy.hero", settingRequest(), seen),
          );
          await seenWaiting(held.pid, /FROM "Project"[\s\S]*FOR UPDATE/, asked);
          await held.release();
          return asked;
        },
      );
    };

    describe("the prices of a project's composed frames", () => {
      // The final route of the studio: both models, the second one dearer.
      const routed = async (models: unknown[]) => {
        const { proposeRoutes } = await import("@/domain/model-routing");
        const { getMakerModels, saveMakerRoutes } = await import(
          "@/server/maker-repository"
        );
        const routes = proposeRoutes(await getMakerModels(asked(a)), {
          openai: true,
          google: true,
        });
        await saveMakerRoutes(asked(a), {
          ...routes,
          final: { models, fallback: true } as typeof routes.final,
        });
      };
      const NANO = { provider: "google", model: "gemini-nano-banana-2.1" };
      const GPT = {
        provider: "openai",
        model: "gpt-image-2",
        quality: "medium",
      };
      const FRAMES = [
        "etsy.hero",
        "etsy.in-use",
        "etsy.lifestyle",
        "instagram.hook",
      ];
      const refsOf = (frames: string[]) =>
        frames.map((frame) => {
          const [destinationId, slotKey] = frame.split(".");
          return { destinationId, slotKey };
        });
      const setModel = (projectId: string, cardId: string, model: object) =>
        db.card.update({
          where: { projectId_cardId: { projectId, cardId } },
          data: { model },
        });

      it("every composed frame's price equals what the queue reserves", async () => {
        const { projectId } = await fresh();
        await saveRealism(projectId, { project: "composed" });
        await cutPhoto(a, projectId);
        // One frame on a cheap model that may move to a dearer one: its most
        // is the dearer one's.
        await routed([NANO, GPT]);
        try {
          await setModel(projectId, "etsy.in-use", { ...NANO, aspect: "4:5" });
          const loaded = await projects.loadProjectBoard(asked(a), projectId);
          const quotes = await queue.settingQuotes(
            asked(a),
            loaded,
            refsOf(FRAMES),
          );
          expect(Object.keys(quotes).sort()).toEqual([...FRAMES].sort());
          for (const ref of refsOf(FRAMES)) {
            const frame = `${ref.destinationId}.${ref.slotKey}`;
            const priced = await queue.estimateSetting(asked(a), {
              projectId,
              ...ref,
            });
            expect(quotes[frame], frame).toEqual({
              typicalMicros: priced.typicalMicros,
              maxMicros: priced.maxMicros,
            });
            // Sent as the most it may cost, it is taken and reserved.
            const { batchId } = await make(a, projectId, ref, priced.maxMicros);
            expect(
              await db.generationJob.findFirstOrThrow({ where: { batchId } }),
            ).toMatchObject({
              cardId: `setting:${frame}`,
              estimateMicros: priced.maxMicros,
            });
          }
          const inUse = quotes["etsy.in-use"] as {
            typicalMicros: number;
            maxMicros: number;
          };
          expect(inUse).toEqual({ typicalMicros: 60_600, maxMicros: 91_200 });
        } finally {
          await db.maker.update({
            where: { id: a.makerId },
            data: { models: {} },
          });
        }
        // Asked for none, it reads none.
        expect(
          await queue.settingQuotes(
            asked(a),
            await projects.loadProjectBoard(asked(a), projectId),
            [],
          ),
        ).toEqual({});
      });

      it("a model with no price or retired is refused in the quote", async () => {
        const { projectId } = await fresh();
        await saveRealism(projectId, { project: "composed" });
        await setModel(projectId, "etsy.hero", {
          provider: "openai",
          model: "gpt-image-9",
          aspect: "1:1",
        });
        const quotes = await queue.settingQuotes(
          asked(a),
          await projects.loadProjectBoard(asked(a), projectId),
          refsOf(["etsy.hero", "etsy.in-use"]),
        );
        expect(quotes["etsy.hero"]).toEqual({ refusal: expect.any(String) });
        // The others are still priced.
        expect(quotes["etsy.in-use"]).toMatchObject({
          maxMicros: expect.any(Number),
        });
        expect(await jobsOf(projectId)).toEqual([]);
      });
    });

    describe("asked for from a page that has gone stale", () => {
      const STALE =
        "This frame changed since you opened this page, so nothing was made or charged. See how it is now, then ask again.";
      const press = (projectId: string, page: Seen) =>
        make(a, projectId, hero, 10_000_000, a.ana, page);
      // The frame's waiting setting ends as its worker writes it.
      const end = (
        projectId: string,
        status: "done" | "failed" | "canceled",
        cardId = "setting:etsy.hero",
      ) =>
        db.$executeRaw`
          UPDATE "GenerationJob" SET "status" = ${status}, "finishedAt" = now(),
            "outputUrl" = ${status === "done" ? SETTING_URL("stale") : null}
          WHERE "projectId" = ${projectId} AND "cardId" = ${cardId}
            AND "status" = 'queued'`;
      const composed = async () => {
        const { projectId } = await fresh();
        await saveRealism(projectId, { project: "composed" });
        await cutPhoto(a, projectId);
        return projectId;
      };

      it.each(["done", "failed"] as const)(
        "a setting that ended %s since is not bought again unseen; from the page as it is now it is",
        async (status) => {
          const projectId = await composed();
          const old = await pageOf(a, projectId);
          expect(old).toEqual({ mounts: true, ended: null });
          await press(projectId, old);
          await end(projectId, status);
          const before = await repo.budget(a.makerId);
          await expect(press(projectId, old)).rejects.toMatchObject({
            reason: "setting-ended",
            message: STALE,
          });
          expect(await jobsOf(projectId)).toHaveLength(1);
          expect(await repo.budget(a.makerId)).toEqual(before);

          // The normal second click, then a tab left on the first one.
          const now = await pageOf(a, projectId);
          expect(now.ended).toBe(
            (await jobsOf(projectId))[0].finishedAt?.toISOString(),
          );
          expect((await press(projectId, now)).queued).toBe(1);
          await end(projectId, status);
          await expect(press(projectId, now)).rejects.toMatchObject({
            reason: "setting-ended",
          });
          expect(await jobsOf(projectId)).toHaveLength(2);
        },
      );

      it("one still on its way says so, one canceled before its call cost nothing, and another frame's is its own", async () => {
        const projectId = await composed();
        const page = await pageOf(a, projectId);
        await press(projectId, page);
        await expect(press(projectId, page)).rejects.toMatchObject({
          reason: "already-queued",
        });
        await end(projectId, "canceled");
        expect(await pageOf(a, projectId)).toEqual(page);
        await make(a, projectId, { ...hero, slotKey: "in-use" });
        await end(projectId, "done", "setting:etsy.in-use");
        expect((await press(projectId, page)).queued).toBe(1);
      });

      it("a generated frame's setting is held to its page too", async () => {
        const { projectId } = await fresh();
        const page = await pageOf(a, projectId);
        expect(page).toEqual({ mounts: false, ended: null });
        await press(projectId, page);
        await end(projectId, "done");
        await expect(press(projectId, page)).rejects.toMatchObject({
          reason: "setting-ended",
        });
        expect(
          (await press(projectId, await pageOf(a, projectId))).queued,
        ).toBe(1);
      });

      it("turned to Generated or to Composed since, nothing is bought", async () => {
        const turned = { reason: "dial-turned", message: STALE };
        const projectId = await composed();
        const wasComposed = await pageOf(a, projectId);
        await saveRealism(projectId, { project: "generated" });
        await expect(press(projectId, wasComposed)).rejects.toMatchObject(
          turned,
        );
        // The other way, whether or not the photo is cut out.
        const wasGenerated = await pageOf(a, projectId);
        const bare = (await fresh()).projectId;
        for (const id of [projectId, bare]) {
          await saveRealism(id, { project: "composed" });
          await expect(press(id, wasGenerated)).rejects.toMatchObject(turned);
          expect(await jobsOf(id)).toEqual([]);
        }
        expect((await press(projectId, wasComposed)).queued).toBe(1);
      });

      it("a dial turned while the click waits for the project is what it is held to", async () => {
        for (const to of ["generated", "composed"] as const) {
          const projectId = await composed();
          const was = to === "generated" ? "composed" : "generated";
          await saveRealism(projectId, { frames: { "etsy.hero": was } });
          const page = await pageOf(a, projectId);
          const answer = await askedWhileTurned(projectId, to, page);
          expect(answer, to).toMatchObject({
            error: { reason: "dial-turned", message: STALE },
          });
          expect(await jobsOf(projectId)).toEqual([]);
        }
      });
    });

    describe("the marker column", () => {
      it("a job keeps a marker record as written, and a job without one reads null", async () => {
        const { projectId } = await fresh();
        const found = await settingJob(a, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.hero",
          status: "done",
          outputUrl: SETTING_URL("kept"),
          marker: markerRecord("found", "kept"),
        });
        const bare = await settingJob(a, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.in-use",
          status: "failed",
        });
        const rows = await db.generationJob.findMany({
          where: { id: { in: [found.jobId, bare.jobId] } },
          select: { id: true, marker: true },
        });
        const byId = new Map(rows.map((r) => [r.id, r.marker]));
        expect(byId.get(found.jobId)).toEqual(markerRecord("found", "kept"));
        expect(byId.get(bare.jobId)).toBeNull();
      });
    });

    describe("the repository keeps settings and frames apart", () => {
      it("a setting and a take of the same frame wait in the queue at once", async () => {
        const { projectId } = await fresh();
        await batch(projectId, "etsy.hero", imageRequest);
        await batch(projectId, "setting:etsy.hero", settingRequest());
        const jobs = await jobsOf(projectId);
        expect(jobs.map((j) => [j.cardId, j.status]).sort()).toEqual([
          ["etsy.hero", "queued"],
          ["setting:etsy.hero", "queued"],
        ]);
      });

      it("a second setting of the same frame is refused while the first waits, in the setting's words", async () => {
        const { projectId } = await fresh();
        await batch(projectId, "setting:etsy.hero", settingRequest());
        await expect(
          batch(projectId, "setting:etsy.hero", settingRequest()),
        ).rejects.toMatchObject({
          reason: "already-queued",
          message: "The setting for this frame is already in the queue.",
        });
        expect(
          (await jobsOf(projectId)).filter(
            (j) => j.cardId === "setting:etsy.hero",
          ),
        ).toHaveLength(1);
      });

      it("the queue refuses a setting request on a frame's card id, and a frame's request on a setting card id", async () => {
        const { projectId } = await fresh();
        await expect(
          batch(projectId, "etsy.lifestyle", settingRequest()),
        ).rejects.toMatchObject({
          reason: "not-in-plan",
          message: "Only a frame set in a place has a setting of its own.",
        });
        await expect(
          batch(projectId, "setting:etsy.lifestyle", imageRequest),
        ).rejects.toMatchObject({
          reason: "not-in-plan",
          message: "Only the scenes switched on in the plan can be generated.",
        });
        // A frame that stands in no place has no setting either.
        await expect(
          batch(projectId, "setting:etsy.detail", settingRequest()),
        ).rejects.toMatchObject({
          reason: "not-in-plan",
          message: "Only a frame set in a place has a setting of its own.",
        });
        expect(await jobsOf(projectId)).toEqual([]);
      });

      it("a project with no product, and a design, have no settings", async () => {
        const { product } = await fresh();
        const bare = await productlessProject(a, product);
        await expect(
          batch(bare, "setting:etsy.hero", settingRequest()),
        ).rejects.toMatchObject({
          reason: "not-in-plan",
          message: "Only a planned project with a product has settings.",
        });
        const design = await db.project.create({
          data: {
            makerId: a.makerId,
            name: "Setting test design",
            type: "design",
            phase: "generation",
          },
          select: { id: true },
        });
        await expect(
          batch(design.id, "setting:etsy.hero", settingRequest()),
        ).rejects.toMatchObject({
          reason: "not-in-plan",
          message: "Only a planned project with a product has settings.",
        });
        expect(await jobsOf(bare)).toEqual([]);
        expect(await jobsOf(design.id)).toEqual([]);
      });

      it("a finished setting keeps its image and marker on the job and writes no card", async () => {
        const { projectId } = await fresh();
        const run = await settingJob(a, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.hero",
          status: "running",
          callStarted: true,
        });
        const marker = markerRecord("found", "landed");
        expect(
          await repo.completeJob(
            run.jobId,
            run.token,
            SETTING_URL("landed"),
            null,
            undefined,
            marker as never,
          ),
        ).toBe(true);
        const job = await db.generationJob.findUniqueOrThrow({
          where: { id: run.jobId },
        });
        expect(job).toMatchObject({
          status: "done",
          outputUrl: SETTING_URL("landed"),
          marker,
        });
        const frame = await db.card.findUniqueOrThrow({
          where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
        });
        expect(frame.outputs).toEqual([]);
        expect(frame.status).toBe("draft");
        expect(
          await db.card.findMany({
            where: { projectId, cardId: { startsWith: "setting:" } },
          }),
        ).toEqual([]);
      });

      it("a setting whose lease was lost writes nothing", async () => {
        const { projectId } = await fresh();
        const run = await settingJob(a, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.hero",
          status: "running",
          callStarted: true,
        });
        expect(
          await repo.completeJob(
            run.jobId,
            "another-lease",
            SETTING_URL("stale"),
            null,
            undefined,
            markerRecord("found") as never,
          ),
        ).toBe(false);
        const job = await db.generationJob.findUniqueOrThrow({
          where: { id: run.jobId },
        });
        expect(job).toMatchObject({
          status: "running",
          outputUrl: null,
          marker: null,
        });
      });

      it("a setting whose project was deleted after its call keeps its job, with no project and no card", async () => {
        const { projectId } = await fresh();
        const run = await settingJob(a, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.hero",
          status: "running",
          callStarted: true,
        });
        await db.project.delete({ where: { id: projectId } });
        const marker = markerRecord("missing");
        expect(
          await repo.completeJob(
            run.jobId,
            run.token,
            SETTING_URL("orphan"),
            null,
            undefined,
            marker as never,
          ),
        ).toBe(true);
        const job = await db.generationJob.findUniqueOrThrow({
          where: { id: run.jobId },
        });
        expect(job).toMatchObject({
          status: "done",
          projectId: null,
          outputUrl: SETTING_URL("orphan"),
          marker,
        });
      });

      it("a setting whose batch was canceled after its call went out still lands", async () => {
        const { projectId } = await fresh();
        const run = await settingJob(a, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.hero",
          status: "running",
          callStarted: true,
        });
        await repo.cancelBatch(a.makerId, run.batchId);
        const marker = markerRecord("cut-off");
        expect(
          await repo.completeJob(
            run.jobId,
            run.token,
            SETTING_URL("canceled-late"),
            null,
            undefined,
            marker as never,
          ),
        ).toBe(true);
        const job = await db.generationJob.findUniqueOrThrow({
          where: { id: run.jobId },
        });
        expect(job).toMatchObject({ status: "done", marker });
      });

      it("a setting of a frame switched off after the click still lands", async () => {
        const { projectId } = await fresh();
        const run = await settingJob(a, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.in-use",
          status: "running",
          callStarted: true,
        });
        await projects.setSlotOff(
          asked(a),
          projectId,
          { destinationId: "etsy", slotKey: "in-use" },
          true,
        );
        const marker = markerRecord("found", "off");
        expect(
          await repo.completeJob(
            run.jobId,
            run.token,
            SETTING_URL("off"),
            null,
            undefined,
            marker as never,
          ),
        ).toBe(true);
        expect(
          await db.generationJob.findUniqueOrThrow({
            where: { id: run.jobId },
          }),
        ).toMatchObject({ status: "done", marker });
      });
    });

    describe("a composed frame's setting waits for the photo's cut-out", () => {
      const FIRST = "Cut out your product's photo first; it is free.";
      const inUse = { destinationId: "etsy", slotKey: "in-use" };
      const composed = async (studio: Studio = a) => {
        const made = await fresh(studio);
        await saveRealism(made.projectId, {
          frames: { "etsy.hero": "composed" },
        });
        return made;
      };
      // Refused whoever asks (its button, an old tab, a member), with nothing
      // queued and nothing reserved.
      const refused = async (
        projectId: string,
        refusal: { reason?: string; message: string },
        studio: Studio = a,
      ) => {
        const before = await repo.budget(studio.makerId);
        for (const person of [studio.ana, studio.bob]) {
          await expect(
            make(studio, projectId, hero, 10_000_000, person),
          ).rejects.toMatchObject({ name: "QueueRefusal", ...refusal });
        }
        await expect(
          repo.enqueueBatch({
            makerId: studio.makerId,
            projectId,
            mode: MODE as "live",
            model: "openai gpt-image-2 medium 2K",
            jobs: [
              {
                cardId: "setting:etsy.hero",
                request: settingRequest() as never,
                estimateMicros: 70_000,
              },
            ],
          }),
        ).rejects.toMatchObject({ name: "QueueRefusal", ...refusal });
        expect(await jobsOf(projectId)).toEqual([]);
        expect(await db.generationBatch.count({ where: { projectId } })).toBe(
          0,
        );
        expect(await repo.budget(studio.makerId)).toEqual(before);
      };
      const NEEDS = { reason: "needs-cutout", message: FIRST };

      it.each([
        ["never cut out", null],
        ["waiting to be cut out", { status: "queued" }],
        ["being cut out", { status: "running" }],
        ["that could not be cut out", { status: "failed", error: "photo" }],
        ["said to be cut out, with no mask", { maskUrl: null }],
        [
          "cut out by a segmenter this Kiln does not run",
          { segmenter: "birefnet-lite@de15b22" },
        ],
        [
          "replaced since it was cut out",
          { photoUrl: "https://stub.local/plaque-before.png" },
        ],
      ] as const)(
        "refused, with nothing queued, for a photo %s",
        async (_photo, cutout) => {
          const { projectId } = await composed();
          if (cutout) await cutPhoto(a, projectId, cutout);
          await refused(projectId, NEEDS);
        },
      );

      it("once the photo is cut out it is queued, and a photo replaced since is asked for again", async () => {
        const { product, projectId } = await composed();
        await cutPhoto(a, projectId);
        expect((await make(a, projectId)).queued).toBe(1);
        expect((await jobsOf(projectId)).map((j) => j.cardId)).toEqual([
          "setting:etsy.hero",
        ]);

        const other = await composed();
        await cutPhoto(a, other.projectId);
        await settingProduct(a, other.product.sku, {
          source: {
            kind: "photo",
            assetUrl: "https://stub.local/plaque-after.png",
          },
        });
        await refused(other.projectId, NEEDS);
        expect(product.id).not.toBe(other.product.id);
      });

      it("another studio's cut-out does not count", async () => {
        const { projectId } = await composed(a);
        const theirs = await composed(b);
        // The other studio cut out its own photo, at the same address, and a
        // row of theirs stands on this studio's product.
        await cutPhoto(b, theirs.projectId);
        const mine = await db.projectProduct.findFirstOrThrow({
          where: { projectId },
          select: { productId: true },
        });
        await cutPhoto(b, theirs.projectId, { productId: mine.productId });
        await refused(projectId, NEEDS);
        // Theirs is theirs: their setting is queued.
        expect((await make(b, theirs.projectId)).queued).toBe(1);
      });

      it("a generated frame's setting asks for no cut-out", async () => {
        const { projectId } = await composed();
        expect((await make(a, projectId, inUse)).queued).toBe(1);
        expect((await jobsOf(projectId)).map((j) => j.cardId)).toEqual([
          "setting:etsy.in-use",
        ]);
      });

      it("one composed frame that waits holds its whole batch back", async () => {
        const { projectId } = await composed();
        await expect(
          repo.enqueueBatch({
            makerId: a.makerId,
            projectId,
            mode: MODE as "live",
            model: "openai gpt-image-2 medium 2K",
            jobs: ["setting:etsy.in-use", "setting:etsy.hero"].map(
              (cardId) => ({
                cardId,
                request: settingRequest() as never,
                estimateMicros: 70_000,
              }),
            ),
          }),
        ).rejects.toMatchObject(NEEDS);
        expect(await jobsOf(projectId)).toEqual([]);
      });

      it("with cut-outs off it says so, and does not ask for one", async () => {
        const { projectId } = await composed();
        await cutPhoto(a, projectId);
        cutouts.off = true;
        try {
          await refused(projectId, {
            message:
              "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.",
          });
          // A frame the model draws still gets its setting.
          expect((await make(a, projectId, inUse)).queued).toBe(1);
        } finally {
          cutouts.off = false;
        }
      });

      it("a product with no photo says so, and does not ask for a cut-out", async () => {
        const { product, projectId } = await composed();
        await settingProduct(a, product.sku, { source: { kind: "form" } });
        await refused(projectId, {
          message:
            "Composed needs a product made from a photo; this one has none.",
        });
      });

      it.each([
        ["Composed", "generated", "composed"],
        ["Generated", "composed", "generated"],
      ] as const)(
        "a dial turned to %s while the queue waits for the project's row decides",
        { timeout: 30_000 },
        async (_label, from, to) => {
          const { projectId } = await fresh();
          await saveRealism(projectId, { frames: { "etsy.hero": from } });
          const asked = askedWhileTurned(projectId, to);
          if (to === "composed") {
            expect(await asked).toMatchObject({ error: NEEDS });
            expect(await jobsOf(projectId)).toEqual([]);
          } else {
            expect(await asked).toMatchObject({ value: { queued: 1 } });
            expect(await jobsOf(projectId)).toHaveLength(1);
          }
        },
      );
    });

    // The frame's dial when its setting is bought decides whether Kiln lays
    // the photo on it once it lands: read under the project's lock.
    describe("a setting asks for its mount", () => {
      const inUse = { destinationId: "etsy", slotKey: "in-use" };
      // A project whose hero is composed and whose in-use is generated, its
      // photo cut out.
      const ready = async (studio: Studio = a) => {
        const made = await fresh(studio);
        await saveRealism(made.projectId, {
          frames: { "etsy.hero": "composed" },
        });
        await cutPhoto(studio, made.projectId);
        return made;
      };
      const requestOf = async (projectId: string, cardId: string) =>
        (
          await db.generationJob.findFirstOrThrow({
            where: { projectId, cardId },
            orderBy: { createdAt: "desc" },
          })
        ).request as Record<string, unknown>;

      it("a composed frame's setting asks for its mount, a generated one's does not", async () => {
        const { projectId } = await ready();
        await make(a, projectId);
        await make(a, projectId, inUse);
        expect(await requestOf(projectId, "setting:etsy.hero")).toMatchObject({
          kind: "setting",
          mount: true,
        });
        expect(
          await requestOf(projectId, "setting:etsy.in-use"),
        ).not.toHaveProperty("mount");
      });

      it("what a caller sends is not believed, each frame of a batch by its own dial", async () => {
        const { projectId } = await ready();
        await repo.enqueueBatch({
          makerId: a.makerId,
          projectId,
          mode: MODE as "live",
          model: "openai gpt-image-2 medium 2K",
          jobs: [
            { cardId: "setting:etsy.hero", mount: false },
            { cardId: "setting:etsy.in-use", mount: true },
          ].map(({ cardId, mount }) => ({
            cardId,
            request: { ...settingRequest(), mount } as never,
            estimateMicros: 70_000,
          })),
        });
        expect(await requestOf(projectId, "setting:etsy.hero")).toEqual({
          ...settingRequest(),
          mount: true,
        });
        expect(await requestOf(projectId, "setting:etsy.in-use")).toEqual(
          settingRequest(),
        );
      });

      it.each([
        ["Composed", "generated", "composed"],
        ["Generated", "composed", "generated"],
      ] as const)(
        "a dial turned to %s while the queue waits for the project's row decides whether it asks",
        { timeout: 30_000 },
        async (_label, from, to) => {
          const { projectId } = await ready();
          await saveRealism(projectId, { frames: { "etsy.hero": from } });
          expect(await askedWhileTurned(projectId, to)).toMatchObject({
            value: { queued: 1 },
          });
          const request = await requestOf(projectId, "setting:etsy.hero");
          if (to === "composed") expect(request.mount).toBe(true);
          else expect(request).not.toHaveProperty("mount");
        },
      );

      it("it is queued once: a second click is refused with today's words", async () => {
        const { projectId } = await ready();
        await make(a, projectId);
        for (const person of [a.ana, a.bob]) {
          await expect(
            make(a, projectId, hero, 10_000_000, person),
          ).rejects.toMatchObject({
            reason: "already-queued",
            message: "The setting for this frame is already in the queue.",
          });
        }
        const jobs = await jobsOf(projectId);
        expect(jobs).toHaveLength(1);
        expect(jobs[0].request).toMatchObject({ mount: true });
      });

      // The setting as a worker has it: running, under a lease of its own.
      const running = async (projectId: string, cardId: string) => {
        const { id } = await db.generationJob.findFirstOrThrow({
          where: { projectId, cardId, status: "queued" },
        });
        const leaseToken = `lease-${id}`;
        await db.generationJob.update({
          where: { id },
          data: {
            status: "running",
            attempt: 1,
            leaseToken,
            leaseUntil: new Date(Date.now() + 120_000),
          },
        });
        return { id, leaseToken };
      };

      it("a move to the next model keeps it", async () => {
        const { projectId } = await ready();
        await make(a, projectId);
        const job = await running(projectId, "setting:etsy.hero");
        expect(
          await repo.fallBackJob(
            job,
            {
              to: { provider: "google", model: "gemini-nano-banana-2.1" },
              rest: [],
              reason: "OpenAI answered 503",
            },
            () => true,
          ),
        ).toBe(true);
        expect(await requestOf(projectId, "setting:etsy.hero")).toMatchObject({
          mount: true,
          model: { provider: "google", model: "gemini-nano-banana-2.1" },
        });
      });

      it("bought on a composed frame it leaves its mount waiting when it lands; on a generated one it does not", async () => {
        const { projectId } = await ready();
        await make(a, projectId);
        await make(a, projectId, inUse);
        const jobs = [];
        for (const cardId of ["setting:etsy.hero", "setting:etsy.in-use"]) {
          const job = await running(projectId, cardId);
          expect(
            await repo.completeJob(
              job.id,
              job.leaseToken,
              SETTING_URL(job.id),
              null,
              undefined,
              markerRecord("found", job.id) as never,
            ),
          ).toBe(true);
          jobs.push(job.id);
        }
        expect(
          await db.mountTask.findMany({
            where: { projectId },
            select: { cardId: true, settingJobId: true, status: true },
          }),
        ).toEqual([
          { cardId: "etsy.hero", settingJobId: jobs[0], status: "queued" },
        ]);
      });
    });

    describe("enqueueSetting", () => {
      it("a frame on and set in a place queues one setting as a batch of one, priced as the button showed", async () => {
        const { projectId } = await fresh();
        const shown = await queue.estimateSetting(asked(a), {
          projectId,
          ...hero,
        });
        const queued = await make(a, projectId, hero, shown.maxMicros);
        expect(queued.queued).toBe(1);
        const batchRow = await db.generationBatch.findUniqueOrThrow({
          where: { id: queued.batchId },
        });
        expect(batchRow).toMatchObject({ count: 1, projectId, mode: MODE });
        const jobs = await jobsOf(projectId);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]).toMatchObject({
          cardId: "setting:etsy.hero",
          status: "queued",
          batchId: queued.batchId,
          estimateMicros: shown.maxMicros,
          memberId: a.ana.memberId,
        });
        expect(jobs[0].request).toMatchObject({
          kind: "setting",
          model: { provider: "openai", model: "gpt-image-2", size: "2k" },
        });
        expect(jobs[0].request).not.toHaveProperty("masterAssetUrl");
        expect(jobs[0].request).not.toHaveProperty("look");
      });

      it("another studio's project is not found, and nothing is queued", async () => {
        const { projectId } = await fresh(a);
        const batchesOfB = () =>
          db.generationBatch.count({ where: { makerId: b.makerId } });
        const bBefore = await batchesOfB();
        await expect(make(b, projectId)).rejects.toMatchObject({
          reason: "not-in-plan",
          message: "project not found",
        });
        await expect(
          queue.estimateSetting(asked(b), { projectId, ...hero }),
        ).rejects.toMatchObject({ message: "project not found" });
        expect(await jobsOf(projectId)).toEqual([]);
        expect(await batchesOfB()).toBe(bBefore);
      });

      it("a project with no product, a frame not set in a place, a version and a frame switched off are refused in their words", async () => {
        const { product, projectId } = await fresh();
        const bare = await productlessProject(a, product);
        await expect(make(a, bare)).rejects.toMatchObject({
          message: "Only a planned project with a product has settings.",
        });
        const inPlace = "Only a frame set in a place has a setting of its own.";
        for (const slotKey of ["detail", "gift", "colours", "video"]) {
          await expect(
            make(a, projectId, { destinationId: "etsy", slotKey }),
          ).rejects.toMatchObject({ message: inPlace });
        }
        for (const slotKey of ["story", "post", "in-place"]) {
          await expect(
            make(a, projectId, { destinationId: "instagram", slotKey }),
          ).rejects.toMatchObject({ message: inPlace });
        }
        await projects.setSlotOff(
          asked(a),
          projectId,
          { destinationId: "etsy", slotKey: "lifestyle" },
          true,
        );
        await expect(
          make(a, projectId, { destinationId: "etsy", slotKey: "lifestyle" }),
        ).rejects.toMatchObject({
          message: "Switch this frame on to make its setting.",
        });
        expect(await jobsOf(projectId)).toEqual([]);
        expect(await jobsOf(bare)).toEqual([]);
      });

      it("a setting already waiting is refused, and nothing more is queued", async () => {
        const { projectId } = await fresh();
        await make(a, projectId);
        await expect(make(a, projectId)).rejects.toMatchObject({
          reason: "already-queued",
          message: "The setting for this frame is already in the queue.",
        });
        expect(await jobsOf(projectId)).toHaveLength(1);
      });

      it("an estimate grown since it was shown is refused", async () => {
        const { projectId } = await fresh();
        const shown = await queue.estimateSetting(asked(a), {
          projectId,
          ...hero,
        });
        await expect(
          make(a, projectId, hero, shown.maxMicros - 1),
        ).rejects.toMatchObject({
          reason: "estimate-changed",
          message: "The estimate changed since it was shown; review it again.",
        });
        expect(await jobsOf(projectId)).toEqual([]);
      });

      it("over the cap the owner reads the cap and a member reads whom to ask", async () => {
        const { projectId } = await fresh();
        await db.maker.update({
          where: { id: a.makerId },
          data: { monthlyCapCents: 0 },
        });
        mode.current = "live";
        try {
          await expect(
            make(a, projectId, hero, 10_000_000, a.ana),
          ).rejects.toMatchObject({
            reason: "cap",
            message: "This batch would go over this month's spending cap.",
          });
          await expect(
            make(a, projectId, hero, 10_000_000, a.bob),
          ).rejects.toMatchObject({
            reason: "cap",
            message: "Over this month's limit: ask Ana.",
          });
        } finally {
          mode.current = MODE;
          await db.maker.update({
            where: { id: a.makerId },
            data: { monthlyCapCents: 10_000 },
          });
        }
        expect(await jobsOf(projectId)).toEqual([]);
      });

      it("a model Kiln no longer offers is refused in the queue's words", async () => {
        const { projectId } = await fresh();
        await db.card.update({
          where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
          data: {
            model: { provider: "openai", model: "gpt-image-9", aspect: "1:1" },
          },
        });
        const refusal = make(a, projectId);
        await expect(refusal).rejects.toMatchObject({ reason: "model" });
        await expect(refusal).rejects.toThrow(/^etsy\.hero: /);
        expect(await jobsOf(projectId)).toEqual([]);
      });

      it("the editor's own prompt and fields never reach the setting; it is built from the plan each time", async () => {
        const { projectId } = await fresh();
        const card = await db.card.findUniqueOrThrow({
          where: { projectId_cardId: { projectId, cardId: "etsy.in-use" } },
        });
        const fields = card.fields as Record<string, { value?: string }>;
        await db.card.update({
          where: { projectId_cardId: { projectId, cardId: "etsy.in-use" } },
          data: {
            promptOverride: "A hand-written prompt about xyzzy",
            fields: {
              ...fields,
              scene: { ...fields.scene, value: "an editor scene about plugh" },
              composition: {
                ...fields.composition,
                value: "an editor composition about frobozz",
              },
            },
          },
        });
        const inUse = { destinationId: "etsy", slotKey: "in-use" };
        const first = await make(a, projectId, inUse);
        const [job] = await db.generationJob.findMany({
          where: { batchId: first.batchId },
        });
        const prompt = (job.request as { prompt: string }).prompt;
        expect(prompt).toContain("solid matte magenta");
        expect(prompt).toContain(KNOBS.light.stops.window.text);
        for (const word of ["xyzzy", "plugh", "frobozz"]) {
          expect(prompt).not.toContain(word);
        }

        // The plan changes; the next setting reads it.
        await repo.cancelBatch(a.makerId, first.batchId);
        const row = await db.project.findUniqueOrThrow({
          where: { id: projectId },
        });
        await db.project.update({
          where: { id: projectId },
          data: {
            plan: withSlotTuning(ProjectPlan.parse(row.plan), inUse, {
              knob: "light",
              stop: "warm",
            }) as unknown as object,
          },
        });
        const second = await make(a, projectId, inUse);
        const [next] = await db.generationJob.findMany({
          where: { batchId: second.batchId },
        });
        const again = (next.request as { prompt: string }).prompt;
        expect(again).toContain(KNOBS.light.stops.warm.text);
        expect(again).not.toContain(KNOBS.light.stops.window.text);
      });

      it("what is asked of the marker is the product at the click; editing it later changes nothing", async () => {
        const { product, projectId } = await fresh();
        const queued = await make(a, projectId);
        const read = async () =>
          (
            await db.generationJob.findFirstOrThrow({
              where: { batchId: queued.batchId },
            })
          ).request as { marker: typeof MARKER_ASK };
        expect((await read()).marker).toMatchObject({
          colour: "#ff00ff",
          colourName: "magenta",
          size: { w: 5, h: 3, d: 0.25, unit: "in" },
          shape: "rounded rectangle plaque",
          view: "front",
        });
        await settingProduct(a, product.sku, {
          dimensions: { w: 9, h: 6, unit: "in" },
          shape: "oval plaque",
        });
        expect((await read()).marker).toMatchObject({
          size: { w: 5, h: 3, d: 0.25, unit: "in" },
          shape: "rounded rectangle plaque",
        });
      });

      it("the price shown before the click equals what the queue reserves", async () => {
        const { projectId } = await fresh();
        const card = await db.card.findUniqueOrThrow({
          where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
        });
        const model = card.model as {
          provider: "openai";
          model: string;
          aspect: string;
          quality?: "medium";
        };
        const route = roleRoute(await getMakerRoutes(asked(a)), "final");
        const shown = takeEstimate(
          { ...model, aspect: "1:1", size: "2k" },
          0,
          route,
        );
        expect(shown).not.toBeNull();
        const estimate = await queue.estimateSetting(asked(a), {
          projectId,
          ...hero,
        });
        expect(estimate.maxMicros).toBe(toMicros(shown?.max ?? 0));
        const queued = await make(a, projectId, hero, estimate.maxMicros);
        const job = await db.generationJob.findFirstOrThrow({
          where: { batchId: queued.batchId },
        });
        expect(job.estimateMicros).toBe(toMicros(shown?.max ?? 0));
      });

      it("the scenes' queue, the chat's paid tools and the HTTP API refuse a setting card id", async () => {
        const { projectId } = await fresh();
        await expect(
          queue.estimateProjectCards(asked(a), projectId, [
            "setting:etsy.hero",
          ]),
        ).rejects.toThrow(
          '"setting:etsy.hero" is not an image card of this project.',
        );
        await expect(
          queue.enqueueProjectCards(asked(a), {
            projectId,
            cardIds: ["setting:etsy.hero"],
          }),
        ).rejects.toThrow(
          '"setting:etsy.hero" is not an image card of this project.',
        );
        expect(await jobsOf(projectId)).toEqual([]);
      });

      it("making a setting cannot queue a frame's take", async () => {
        const { projectId } = await fresh();
        await make(a, projectId);
        const jobs = await jobsOf(projectId);
        expect(jobs.map((j) => j.cardId)).toEqual(["setting:etsy.hero"]);
        expect(jobs.some((j) => j.cardId === "etsy.hero")).toBe(false);
      });

      it("a setting's cost counts in the month, the cap, the person's spend, the project's spend on Home and the provider's last call", async () => {
        const { homeStats } = await import("@/server/home-repository");
        const { providerHealth } = await import("@/server/provider-health");
        const before = await repo.budget(b.makerId);
        const { projectId } = await fresh(b);
        const finishedAt = new Date();
        await settingJob(b, {
          mode: "live",
          projectId,
          cardId: "setting:etsy.hero",
          status: "done",
          memberId: b.bob.memberId,
          actualMicros: 71_000,
          outputUrl: SETTING_URL("spent"),
          marker: markerRecord("found", "spent"),
          finishedAt,
        });
        const after = await repo.budget(b.makerId);
        expect(after.spentMicros - before.spentMicros).toBe(71_000);
        const people = await repo.spendByMember(b.as(b.ana));
        expect(
          people.find((p) => p.memberId === b.bob.memberId)?.spentMicros,
        ).toBe(71_000);
        expect(
          (await homeStats(b.makerId)).projects.get(projectId)?.spentMicros,
        ).toBe(71_000);
        const openai = (await providerHealth(b.as(b.ana))).find(
          (h) => h.provider === "openai",
        );
        expect(openai?.lastOkAt).toBe(finishedAt.toISOString());
      });
    });
  },
);
