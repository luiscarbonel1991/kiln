import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
    const { ProjectPlan, withSlotTuning } = await import("@/domain/plan");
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
    const batch = (projectId: string, cardId: string, request: unknown) =>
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
          },
        ],
      });
    const asked = (studio: Studio, person = studio.ana) => studio.as(person);
    const make = (
      studio: Studio,
      projectId: string,
      slot = hero,
      shownMaxMicros = 10_000_000,
      person = studio.ana,
    ) =>
      queue.enqueueSetting(asked(studio, person), {
        projectId,
        ...slot,
        shownMaxMicros,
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
  },
);
