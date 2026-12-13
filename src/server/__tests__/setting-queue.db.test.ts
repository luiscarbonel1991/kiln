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
  },
);
