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
import {
  askedOf,
  cutoutRow,
  markedSetting,
  mountRecord,
  platePhoto,
  settingBytes,
} from "@/server/__tests__/fixtures/mount-project";
import {
  closeSettingStudio,
  plannedProject,
  SETTING_URL,
  settingJob,
  settingProduct,
  settingRequest,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";

// Two studios' mounted takes on one database (the throwaway Postgres: see
// isolation.db.test.ts). The readers of a take (the board's facts, the
// delivery's sources) know a mounted one; neither studio reads, mounts on or
// mounts with the other's. Mount rows are written straight into the table,
// except where a mount is asked for. No provider may be reached.
const MODE = "mount-isolation-test";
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

const HERO = { destinationId: "etsy", slotKey: "hero" };
const FIRST = {
  nudge: { dx: 0, dy: 0, size: 0 },
  front: "nothing" as const,
  light: "matched" as const,
};

describe.skipIf(!enabled)(
  "two studios' mounted takes on one database",
  async () => {
    const { db } = await import("@/lib/db");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const { outputFacts, outputSources } = await import(
      "@/server/generation-repository"
    );
    const { modelLabel } = await import("@/domain/model-defaults");
    const { currentSegmenterId } = await import("@/server/cutout/mode");

    const stamp = Date.now();
    let a: Studio;
    let b: Studio;
    let aProject = "";
    let bProject = "";
    let aSetting = "";
    let aCutout = "";
    let aHash: string | null = null;
    const aPhoto = `https://stub.local/products/shared-${stamp}.png`;
    const aMount = `https://stub.local/mounts/a-${stamp}.png`;
    const bMount = `https://stub.local/mounts/b-${stamp}.png`;
    const aJobTake = `https://stub.local/cards/a-job-${stamp}.png`;
    const prompt = `A real photograph of a place, setting-prompt-${stamp}`;

    const photo = platePhoto({
      width: 2200,
      height: 1400,
      plate: { x: 100, y: 100, w: 2000, h: 1200 },
    });
    const assets = new Map<string, Uint8Array>();
    const fetchAsset = vi.fn(async (url: string) => {
      const bytes = assets.get(url);
      if (!bytes) throw new Error(`nothing stored at ${url}`);
      return { bytes: Buffer.from(bytes), base64: "", mime: "image/png" };
    });
    const storeAsset = vi.fn(
      async (_bytes: Uint8Array, _mime: string, prefix: string) =>
        `https://stub.local/${prefix}/asked-${stamp}-${storeAsset.mock.calls.length}.png`,
    );

    beforeAll(async () => {
      a = await openStudio(`mnti-a-${stamp}`);
      b = await openStudio(`mnti-b-${stamp}`);
      // Both studios' products carry the same photo address; only A cut it
      // out.
      const aProduct = await settingProduct(a, `MNTI-A-${stamp}`, {
        source: { kind: "photo", assetUrl: aPhoto },
      });
      const bProduct = await settingProduct(b, `MNTI-B-${stamp}`, {
        source: { kind: "photo", assetUrl: aPhoto },
      });
      aProject = await plannedProject(a, aProduct);
      bProject = await plannedProject(b, bProduct);
      aHash =
        (
          await db.projectProduct.findFirstOrThrow({
            where: { projectId: aProject },
          })
        ).productHash ?? null;

      for (const [studio, projectId, tag] of [
        [a, aProject, "a"],
        [b, bProject, "b"],
      ] as const) {
        const maskUrl = `https://stub.local/masks/mnti-${tag}-${stamp}.png`;
        const marked = markedSetting(
          settingBytes("wall"),
          askedOf(5, 3),
          maskUrl,
        );
        assets.set(SETTING_URL(`mnti-${tag}-${stamp}`), settingBytes("wall"));
        assets.set(maskUrl, marked.maskPng);
        const { jobId } = await settingJob(studio, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.hero",
          status: "done",
          outputUrl: SETTING_URL(`mnti-${tag}-${stamp}`),
          marker: marked.marker as unknown as Prisma.InputJsonValue,
          actualMicros: 61_000,
          request: settingRequest(prompt),
        });
        if (studio === a) aSetting = jobId;
      }
      assets.set(aPhoto, photo.photo);
      const cutoutMask = `https://stub.local/cutouts/mnti-a-${stamp}.png`;
      assets.set(cutoutMask, photo.mask);
      aCutout = await cutoutRow(a, {
        productId: aProduct.id,
        photoUrl: aPhoto,
        status: "done",
        segmenter: currentSegmenterId() ?? "fake",
        maskUrl: cutoutMask,
      });

      // A's hero shows a mounted take; an older take of the in-use frame was
      // made by a job.
      await db.productMount.create({
        data: {
          makerId: a.makerId,
          projectId: aProject,
          cardId: "etsy.hero",
          settingJobId: aSetting,
          cutoutId: aCutout,
          outputUrl: aMount,
          record: mountRecord({
            setting: {
              jobId: aSetting,
              model: { provider: "openai", model: "gpt-image-2" },
              costMicros: 61_000,
            },
            cutout: {
              id: aCutout,
              segmenter: "birefnet-lite@de15b22",
              photoUrl: aPhoto,
            },
            product: { hash: aHash, size: { w: 5, h: 3, d: 0.25, unit: "in" } },
            mountedAt: "2026-12-13T11:00:00.000Z",
          }),
        },
      });
      await db.card.update({
        where: {
          projectId_cardId: { projectId: aProject, cardId: "etsy.hero" },
        },
        data: { outputs: [aMount], status: "done" },
      });
      const take = await settingJob(a, {
        mode: MODE,
        projectId: aProject,
        cardId: "etsy.in-use",
        status: "done",
        outputUrl: aJobTake,
        actualMicros: 70_000,
      });
      await db.generationJob.update({
        where: { id: take.jobId },
        data: { productHash: "hash-job" },
      });
      // B's own mount row, of its own project.
      await db.productMount.create({
        data: {
          makerId: b.makerId,
          projectId: bProject,
          cardId: "etsy.hero",
          settingJobId: "b-setting",
          cutoutId: "b-cutout",
          outputUrl: bMount,
          record: mountRecord({
            product: { hash: "hash-b", size: { w: 5, h: 3, unit: "in" } },
          }),
        },
      });
    });

    afterAll(async () => {
      await closeSettingStudio(a);
      await closeSettingStudio(b);
    });

    beforeEach(() => {
      fetchAsset.mockClear();
      storeAsset.mockClear();
      reached.calls = 0;
    });

    it("outputFacts of a mounted take: its product version, no check, composed on the setting's model", async () => {
      const facts = await outputFacts(a.as(a.bob), aProject, [
        aMount,
        aJobTake,
      ]);
      expect(facts.get(aMount)).toEqual({
        productHash: aHash,
        check: null,
        composed: true,
        composedOn: modelLabel({ provider: "openai", model: "gpt-image-2" }),
      });
      expect(facts.get(aJobTake)).toMatchObject({
        productHash: "hash-job",
        composed: false,
        composedOn: null,
      });
    });

    it("outputSources gives it a source: composed, the setting's model and label, its measured cost, the segmenter, generated when it was mounted", async () => {
      const sources = await outputSources(a.as(a.ana), aProject, [aMount]);
      expect(sources.get(aMount)).toMatchObject({
        prompt,
        provider: "openai",
        model: "gpt-image-2",
        label: modelLabel({ provider: "openai", model: "gpt-image-2" }),
        costMicros: 61_000,
        generatedAt: "2026-12-13T11:00:00.000Z",
        composed: { segmenter: "birefnet-lite@de15b22", composer: "mount-1" },
      });
      expect(sources.get(aMount)?.check).toBeUndefined();
    });

    it("studio B's outputFacts and outputSources never return A's mounts, and B cannot mount on A's project, read its mounts or use its cut-out", {
      timeout: 60_000,
    }, async () => {
      const { lastMount, mountProduct } = await import(
        "@/server/mount-repository"
      );
      const { mountsOf } = await import("@/server/mount-records");
      // B asks after A's mounted take, through A's project and through its own.
      for (const projectId of [aProject, bProject]) {
        expect((await outputFacts(b.as(b.ana), projectId, [aMount])).size).toBe(
          0,
        );
        expect(
          (await outputSources(b.as(b.ana), projectId, [aMount])).size,
        ).toBe(0);
        expect((await mountsOf(b.as(b.ana), projectId, [aMount])).size).toBe(0);
      }
      // A, asking through its own project, reads neither B's mount.
      expect((await outputFacts(a.as(a.ana), aProject, [bMount])).size).toBe(0);
      expect((await mountsOf(a.as(a.ana), aProject, [bMount])).size).toBe(0);
      // Each reads its own.
      expect(
        (await mountsOf(a.as(a.ana), aProject, [aMount])).get(aMount),
      ).toMatchObject({
        settingJobId: aSetting,
      });
      expect(await lastMount(b.as(b.ana), aProject, "etsy.hero")).toBeNull();
      expect(
        (await lastMount(a.as(a.ana), aProject, "etsy.hero"))?.outputUrl,
      ).toBe(aMount);

      const before = {
        aCards: await db.card.findMany({ where: { projectId: aProject } }),
        bCards: await db.card.findMany({ where: { projectId: bProject } }),
        mounts: await db.productMount.findMany({
          where: { makerId: { in: [a.makerId, b.makerId] } },
          orderBy: { id: "asc" },
        }),
      };
      // B on A's project: not found.
      await expect(
        mountProduct(b.as(b.ana), aProject, HERO, FIRST, {
          fetchAsset,
          storeAsset,
        }),
      ).rejects.toThrow("project not found");
      // B on its own project, whose photo A cut out: B has no cut-out.
      await expect(
        mountProduct(b.as(b.ana), bProject, HERO, FIRST, {
          fetchAsset,
          storeAsset,
        }),
      ).rejects.toThrow(
        "Cut out your product's photo first, on its page; it is free.",
      );
      expect(fetchAsset).not.toHaveBeenCalled();
      expect(storeAsset).not.toHaveBeenCalled();
      expect({
        aCards: await db.card.findMany({ where: { projectId: aProject } }),
        bCards: await db.card.findMany({ where: { projectId: bProject } }),
        mounts: await db.productMount.findMany({
          where: { makerId: { in: [a.makerId, b.makerId] } },
          orderBy: { id: "asc" },
        }),
      }).toEqual(before);

      // A mounts on its own, through the lookups under its maker.
      const { outputUrl } = await mountProduct(
        a.as(a.ana),
        aProject,
        HERO,
        FIRST,
        {
          fetchAsset,
          storeAsset,
        },
      );
      const fetched = fetchAsset.mock.calls.map(([url]) => url);
      expect(fetched).toContain(aPhoto);
      expect(fetched).toContain(SETTING_URL(`mnti-a-${stamp}`));
      expect(fetched).not.toContain(SETTING_URL(`mnti-b-${stamp}`));
      const row = await db.productMount.findFirstOrThrow({
        where: { outputUrl },
      });
      expect(row).toMatchObject({
        makerId: a.makerId,
        projectId: aProject,
        settingJobId: aSetting,
        cutoutId: aCutout,
      });
      expect((await outputFacts(b.as(b.ana), aProject, [outputUrl])).size).toBe(
        0,
      );
      expect(reached.calls).toBe(0);
    });
  },
);
