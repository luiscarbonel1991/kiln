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
  askedOf,
  cutoutRow,
  markedSetting,
  mountRecord,
  platePhoto,
  settingBytes,
} from "@/server/__tests__/fixtures/mount-project";
import { saveRealism } from "@/server/__tests__/fixtures/realism-project";
import {
  closeSettingStudio,
  markerRecord,
  plannedProject,
  productlessProject,
  SETTING_URL,
  settingJob,
  settingProduct,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";
import type { CurrentMaker } from "@/server/maker-repository";

// Mounting a product's photo on its frame's setting, against the throwaway
// Postgres (see isolation.db.test.ts): studios of their own, projects and
// settings written straight into the tables in a mode no worker claims, and
// the settings issue 18 committed as the images fetched. The fetch and the
// store are handed in; the composing is real (ImageMagick and the pixel
// pass). Nothing is paid: no provider may be reached from here.
const MODE = "mount-repository-test";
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
const FAILED =
  "Kiln could not mount your product this time; nothing was spent. Try again.";
const NO_CUTOUT = "Cut out your product's photo first; it is free.";
const IN_QUEUE =
  "This frame has a take in the queue; mount your product when it lands.";
const STUDIO_BUSY =
  "Kiln is already mounting a product; try again in a moment.";
const SERVER_BUSY =
  "Kiln is busy mounting other products; try again in a moment.";

const mod = () => import("@/server/mount-repository");

describe.skipIf(!enabled)(
  "mounting a product on its setting (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const { readMountRecord, MountRecord } = await import("@/domain/mount");
    const { currentSegmenterId } = await import("@/server/cutout/mode");
    const { ProjectPlan } = await import("@/domain/plan");

    const stamp = Date.now();
    const studios: Studio[] = [];
    let a: Studio;
    let b: Studio;
    let c: Studio;
    const segmenter = () => currentSegmenterId() ?? "fake";

    // Every stored image a mount may fetch, by its address.
    const assets = new Map<string, { bytes: Uint8Array; mime: string }>();
    const fetchAsset = vi.fn(async (url: string) => {
      const asset = assets.get(url);
      if (!asset) throw new Error(`nothing stored at ${url}`);
      return {
        bytes: Buffer.from(asset.bytes),
        base64: "",
        mime: asset.mime,
      };
    });
    let storedCount = 0;
    const storeAsset = vi.fn(
      async (_bytes: Uint8Array, _mime: string, prefix: string) =>
        `https://stub.local/${prefix}/mount-${stamp}-${++storedCount}.png`,
    );
    const deps = () => ({ fetchAsset, storeAsset });

    const photo = platePhoto({
      width: 2200,
      height: 1400,
      plate: { x: 100, y: 100, w: 2000, h: 1200 },
    });

    type Fresh = {
      projectId: string;
      productId: string;
      photoUrl: string;
      settingJobId: string;
      cutoutId: string | null;
    };

    // A photo product, its planned project, the hero's setting (the wall,
    // marker found) and the photo's done cut-out, each stored image
    // registered for the fetch. Every part can be changed.
    async function fresh(
      studio: Studio,
      tag: string,
      options: {
        dims?: { w: number; h: number; d?: number; unit: "in" };
        source?: "photo" | "form";
        setting?: "wall" | "desk";
        marker?: (m: SceneMarker) => SceneMarker;
        cutout?:
          | "done"
          | "queued"
          | "running"
          | "failed"
          | "other-segmenter"
          | "none";
      } = {},
    ): Promise<Fresh> {
      const t = `${tag}-${stamp}`;
      const photoUrl = `https://stub.local/products/plate-${t}.png`;
      const product = await settingProduct(studio, `MNT-${t}`, {
        ...(options.dims ? { dimensions: options.dims } : {}),
        source:
          options.source === "form"
            ? { kind: "form" }
            : { kind: "photo", assetUrl: photoUrl },
      });
      const projectId = await plannedProject(studio, product);
      const which = options.setting ?? "wall";
      const bytes = settingBytes(which);
      const maskUrl = `https://stub.local/masks/${t}.png`;
      const marked = markedSetting(
        bytes,
        which === "desk" ? askedOf(8, 2) : askedOf(5, 3),
        maskUrl,
      );
      const marker = options.marker
        ? options.marker(marked.marker)
        : marked.marker;
      const outputUrl = SETTING_URL(t);
      assets.set(outputUrl, { bytes, mime: "image/png" });
      assets.set(maskUrl, { bytes: marked.maskPng, mime: "image/png" });
      assets.set(photoUrl, { bytes: photo.photo, mime: "image/png" });
      const { jobId } = await settingJob(studio, {
        mode: MODE,
        projectId,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl,
        marker: marker as unknown as Prisma.InputJsonValue,
        actualMicros: 61_000,
      });
      const kind = options.cutout ?? "done";
      let cutoutId: string | null = null;
      if (kind !== "none") {
        const cutoutMask = `https://stub.local/cutouts/${t}.png`;
        assets.set(cutoutMask, { bytes: photo.mask, mime: "image/png" });
        cutoutId = await cutoutRow(studio, {
          productId: product.id,
          photoUrl,
          status: kind === "other-segmenter" ? "done" : kind,
          segmenter:
            kind === "other-segmenter" ? "birefnet-lite@older" : segmenter(),
          maskUrl: cutoutMask,
        });
      }
      return {
        projectId,
        productId: product.id,
        photoUrl,
        settingJobId: jobId,
        cutoutId,
      };
    }

    // What a mount may write: the studio's mount rows and its cards.
    async function written(studio: Studio) {
      return {
        mounts: await db.productMount.findMany({
          where: { makerId: studio.makerId },
          orderBy: { id: "asc" },
        }),
        cards: await db.card.findMany({
          where: { project: { makerId: studio.makerId } },
          orderBy: [{ projectId: "asc" }, { cardId: "asc" }],
        }),
      };
    }

    async function heroCard(projectId: string) {
      return db.card.findUniqueOrThrow({
        where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
      });
    }

    // A refusal: its words, nothing fetched, stored or written.
    async function refused(
      studio: Studio,
      run: () => Promise<unknown>,
      words: string,
    ) {
      const before = await written(studio);
      await expect(run()).rejects.toThrow(words);
      const { MountRefusal } = await mod();
      await expect(run()).rejects.toBeInstanceOf(MountRefusal);
      expect(fetchAsset).not.toHaveBeenCalled();
      expect(storeAsset).not.toHaveBeenCalled();
      expect(await written(studio)).toEqual(before);
    }

    // A fetch that waits until it is let go, so a mount stays running.
    function held() {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = { yes: false };
      const fetch = vi.fn(async (url: string) => {
        entered.yes = true;
        await gate;
        return fetchAsset(url);
      });
      return { fetch, release, entered };
    }

    beforeAll(async () => {
      a = await openStudio(`mnt-a-${stamp}`);
      b = await openStudio(`mnt-b-${stamp}`);
      c = await openStudio(`mnt-c-${stamp}`);
      studios.push(a, b, c);
    });

    afterAll(async () => {
      for (const studio of studios) await closeSettingStudio(studio);
    });

    beforeEach(() => {
      fetchAsset.mockClear();
      storeAsset.mockClear();
      reached.calls = 0;
      cutouts.off = false;
    });

    it("a mount row is written under its studio and goes with its project", async () => {
      const f = await fresh(a, "row");
      const row = await db.productMount.create({
        data: {
          makerId: a.makerId,
          projectId: f.projectId,
          cardId: "etsy.hero",
          settingJobId: f.settingJobId,
          cutoutId: f.cutoutId ?? "none",
          outputUrl: `https://stub.local/mounts/row-${stamp}.png`,
          record: mountRecord(),
        },
      });
      expect(
        await db.productMount.findMany({
          where: { makerId: a.makerId, projectId: f.projectId },
        }),
      ).toEqual([row]);
      await db.project.delete({ where: { id: f.projectId } });
      expect(await db.productMount.findMany({ where: { id: row.id } })).toEqual(
        [],
      );
    });

    it("a mount writes the composite, one row and the frame's take in one go; an earlier approval no longer matches", {
      timeout: 60_000,
    }, async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "write");
      // The hero shows an approved take made by a model.
      const old = `https://stub.local/cards/old-${stamp}.png`;
      await db.card.update({
        where: {
          projectId_cardId: { projectId: f.projectId, cardId: "etsy.hero" },
        },
        data: {
          outputs: [old],
          status: "done",
          vectorUrl: "https://stub.local/v.svg",
        },
      });
      const project = await db.project.findUniqueOrThrow({
        where: { id: f.projectId },
      });
      const plan = ProjectPlan.parse(project.plan);
      const approved = {
        ...plan,
        destinations: plan.destinations.map((d) =>
          d.destinationId === "etsy"
            ? {
                ...d,
                slots: d.slots.map((s) =>
                  s.key === "hero" ? { ...s, approvedOutput: old } : s,
                ),
              }
            : d,
        ),
      };
      await db.project.update({
        where: { id: f.projectId },
        data: { plan: approved as unknown as Prisma.InputJsonValue },
      });

      // A member mounts: project work, not the owner's alone.
      const result = await mountProduct(
        a.as(a.bob),
        f.projectId,
        HERO,
        FIRST,
        deps(),
      );
      expect(storeAsset).toHaveBeenCalledOnce();
      const [bytes, mime, prefix] = storeAsset.mock.calls[0];
      expect(mime).toBe("image/png");
      expect(prefix).toBe("mounts");
      expect(Buffer.from(bytes).subarray(1, 4).toString("latin1")).toBe("PNG");
      const url = await storeAsset.mock.results[0].value;
      expect(result).toEqual({ outputUrl: url });

      const rows = await db.productMount.findMany({
        where: { makerId: a.makerId, projectId: f.projectId },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        makerId: a.makerId,
        projectId: f.projectId,
        cardId: "etsy.hero",
        settingJobId: f.settingJobId,
        cutoutId: f.cutoutId,
        outputUrl: url,
      });
      const card = await heroCard(f.projectId);
      expect(card.outputs).toEqual([url]);
      expect(card.status).toBe("done");
      expect(card.vectorUrl).toBeNull();
      // The plan still approves the old take: the frame reads to review.
      const after = ProjectPlan.parse(
        (await db.project.findUniqueOrThrow({ where: { id: f.projectId } }))
          .plan,
      );
      const slot = after.destinations
        .find((d) => d.destinationId === "etsy")
        ?.slots.find((s) => s.key === "hero");
      expect(slot?.approvedOutput).toBe(old);
      expect(slot?.approvedOutput).not.toBe((card.outputs as string[])[0]);
      expect(reached.calls).toBe(0);
    });

    it("the record parses; its setting model is the one that answered, its cost the setting job's, its product hash the project's version", {
      timeout: 60_000,
    }, async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "record");
      await db.generationJob.update({
        where: { id: f.settingJobId },
        data: {
          usage: {
            answered: "gpt-image-1.5",
            inputTextTokens: 240,
            inputImageTokens: 0,
            outputTokens: 4200,
          },
        },
      });
      const { outputUrl } = await mountProduct(
        a.as(a.ana),
        f.projectId,
        HERO,
        FIRST,
        deps(),
      );
      const row = await db.productMount.findFirstOrThrow({
        where: { makerId: a.makerId, outputUrl },
      });
      const record = readMountRecord(row.record);
      expect(record).not.toBeNull();
      expect(MountRecord.parse(row.record)).toEqual(record);
      const version = await db.projectProduct.findFirstOrThrow({
        where: { projectId: f.projectId },
      });
      expect(version.productHash).toBeTruthy();
      const [stored] = storeAsset.mock.calls[0];
      const view = new DataView(
        stored.buffer,
        stored.byteOffset,
        stored.byteLength,
      );
      expect(record).toMatchObject({
        v: 1,
        composer: "mount-3",
        setting: {
          jobId: f.settingJobId,
          model: { provider: "openai", model: "gpt-image-1.5" },
          costMicros: 61_000,
        },
        cutout: {
          id: f.cutoutId,
          segmenter: segmenter(),
          photoUrl: f.photoUrl,
        },
        product: {
          hash: version.productHash,
          size: { w: 5, h: 3, d: 0.25, unit: "in" },
        },
        scene: { width: 1024, height: 1536 },
        canvas: { width: view.getUint32(16), height: view.getUint32(20) },
        nudge: { dx: 0, dy: 0, size: 0 },
        front: "nothing",
        light: { mode: "matched" },
        placement: { overhang: 1.03 },
      });
      expect(record?.warnings).toContain("small-at-1k");
      expect(record?.warnings).not.toContain("magenta-shows");
      expect(Number.isNaN(Date.parse(record?.mountedAt ?? ""))).toBe(false);
    });

    it("another studio's project is not found, and nothing is written", async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "theirs");
      await refused(
        a,
        () => mountProduct(b.as(b.ana), f.projectId, HERO, FIRST, deps()),
        "project not found",
      );
    });

    it("a project with no product is refused: only a product made from a photo can be mounted", async () => {
      const { mountProduct } = await mod();
      const product = await settingProduct(a, `MNT-bare-${stamp}`);
      const projectId = await productlessProject(a, product);
      await refused(
        a,
        () => mountProduct(a.as(a.ana), projectId, HERO, FIRST, deps()),
        "Only a product made from a photo can be mounted.",
      );
    });

    it("a product not made from a photo is refused in the same words", async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "form", { source: "form", cutout: "none" });
      await refused(
        a,
        () => mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps()),
        "Only a product made from a photo can be mounted.",
      );
    });

    it("a frame not set in a place is refused in the setting's words", async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "detail");
      await refused(
        a,
        () =>
          mountProduct(
            a.as(a.ana),
            f.projectId,
            { destinationId: "etsy", slotKey: "detail" },
            FIRST,
            deps(),
          ),
        "Only a frame set in a place has a setting of its own.",
      );
    });

    it("a frame switched off is refused in the setting's words", async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "off");
      const project = await db.project.findUniqueOrThrow({
        where: { id: f.projectId },
      });
      const plan = ProjectPlan.parse(project.plan);
      const off = {
        ...plan,
        destinations: plan.destinations.map((d) =>
          d.destinationId === "etsy"
            ? {
                ...d,
                slots: d.slots.map((s) =>
                  s.key === "hero" ? { ...s, off: true } : s,
                ),
              }
            : d,
        ),
      };
      await db.project.update({
        where: { id: f.projectId },
        data: { plan: off as unknown as Prisma.InputJsonValue },
      });
      await refused(
        a,
        () => mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps()),
        "Switch this frame on to make its setting.",
      );
    });

    it("a frame with no finished setting is refused", async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "unset");
      // The in-use frame has only a failed setting.
      await settingJob(a, {
        mode: MODE,
        projectId: f.projectId,
        cardId: "setting:etsy.in-use",
        status: "failed",
        error: "OpenAI answered 503",
      });
      for (const slotKey of ["in-use", "lifestyle"]) {
        await refused(
          a,
          () =>
            mountProduct(
              a.as(a.ana),
              f.projectId,
              { destinationId: "etsy", slotKey },
              FIRST,
              deps(),
            ),
          "This frame has no setting to mount on.",
        );
      }
    });

    it("a setting whose marker was not found is refused", async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "nomarker");
      await settingJob(a, {
        mode: MODE,
        projectId: f.projectId,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`nomarker-newer-${stamp}`),
        marker: markerRecord("missing"),
        finishedAt: new Date(Date.now() + 60_000),
      });
      // It names the button the frame has.
      for (const [realism, button] of [
        ["generated", "setting"],
        ["composed", "scene"],
      ] as const) {
        await saveRealism(f.projectId, { frames: { "etsy.hero": realism } });
        await refused(
          a,
          () => mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps()),
          `Kiln has no marker to mount on: make another ${button}.`,
        );
      }
    });

    it("a photo with no done cut-out by this Kiln's segmenter is refused: none, queued, running, failed or another segmenter's", async () => {
      const { mountProduct } = await mod();
      for (const cutout of [
        "none",
        "queued",
        "running",
        "failed",
        "other-segmenter",
      ] as const) {
        const f = await fresh(a, `cut-${cutout}`, { cutout });
        await refused(
          a,
          () => mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps()),
          NO_CUTOUT,
        );
      }
    });

    it("with cut-outs off on this Kiln a mount is refused in their words", async () => {
      const { mountProduct } = await mod();
      const { CUTOUTS_OFF } = await import("@/lib/cutout-words");
      const f = await fresh(a, "cuts-off");
      cutouts.off = true;
      try {
        await refused(
          a,
          () => mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps()),
          CUTOUTS_OFF,
        );
      } finally {
        cutouts.off = false;
      }
    });

    it("a frame with a take queued or running is refused until it lands", async () => {
      const { mountProduct } = await mod();
      for (const status of ["queued", "running"] as const) {
        const f = await fresh(a, `busy-${status}`);
        await settingJob(a, {
          mode: MODE,
          projectId: f.projectId,
          cardId: "etsy.hero",
          status,
        });
        await refused(
          a,
          () => mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps()),
          IN_QUEUE,
        );
      }
    });

    it("a product whose size changed since the setting was made is refused", async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "resized");
      const version = await db.projectProduct.findFirstOrThrow({
        where: { projectId: f.projectId },
      });
      await db.projectProduct.update({
        where: {
          projectId_productId: {
            projectId: f.projectId,
            productId: version.productId,
          },
        },
        data: {
          productSnapshot: {
            ...(version.productSnapshot as Prisma.JsonObject),
            dimensions: { w: 6, h: 4, d: 0.25, unit: "in" },
          },
        },
      });
      await refused(
        a,
        () => mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps()),
        "Your product's size changed since this setting was made; make another setting.",
      );
    });

    // A setting whose marker is seen from an angle: its bottom edge drawn 6 %
    // shorter than the top.
    const angled = (name: string) =>
      fresh(a, name, {
        marker: (m) => {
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
        },
      });

    it("a marker seen from an angle is refused: the photo was taken from the front; with the camera at eye level it does not say to set it, and names the button the frame has", async () => {
      const { mountProduct } = await mod();
      const f = await angled("angle");
      for (const [realism, words] of [
        ["generated", "Make another setting."],
        ["composed", "Make another scene."],
      ] as const) {
        await saveRealism(f.projectId, { frames: { "etsy.hero": realism } });
        await refused(
          a,
          () => mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps()),
          `Kiln sees this marker from an angle, and your photo was taken from the front, so it would not sit right. ${words}`,
        );
      }
    });

    it("a marker seen from an angle on a frame whose camera looks down is refused, saying to set it to eye level first", async () => {
      const { mountProduct } = await mod();
      const { withSlotTuning } = await import("@/domain/plan");
      const { retuneSlot } = await import("@/server/slot-tuning");
      const f = await angled("angle-down");
      for (const stop of ["above", "overhead"] as const) {
        await retuneSlot(a.as(a.ana), f.projectId, HERO, (plan) =>
          withSlotTuning(plan, HERO, { knob: "camera", stop }),
        );
        await refused(
          a,
          () => mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps()),
          "Kiln sees this marker from an angle, and your photo was taken from the front, so it would not sit right. Set the camera to eye level, then make another setting.",
        );
      }
    });

    it("a marker out of shape is refused, naming the product's size (the desk: 8 x 2 in)", async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "desk", {
        dims: { w: 8, h: 2, d: 0.25, unit: "in" },
        setting: "desk",
      });
      await refused(
        a,
        () => mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, deps()),
        "The marker came out a different shape from your product (8 x 2 in), so your product would not fit it. Make another setting.",
      );
    });

    it("a job that became active between the check and the write: refused, nothing written, the stored composite left unused", {
      timeout: 60_000,
    }, async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "raced");
      const before = await written(a);
      let jobId = "";
      const racing = vi.fn(async (url: string) => {
        if (!jobId) {
          jobId = (
            await settingJob(a, {
              mode: MODE,
              projectId: f.projectId,
              cardId: "etsy.hero",
              status: "queued",
            })
          ).jobId;
        }
        return fetchAsset(url);
      });
      try {
        await expect(
          mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, {
            fetchAsset: racing,
            storeAsset,
          }),
        ).rejects.toThrow(IN_QUEUE);
        expect(storeAsset).toHaveBeenCalledOnce();
        expect(await written(a)).toEqual(before);
      } finally {
        await db.generationJob.updateMany({
          where: { id: jobId, makerId: a.makerId },
          data: { status: "canceled", finishedAt: new Date() },
        });
      }
    });

    it("a fetch that fails, a pass past its time and a store that fails three times: the maker's words, nothing written", {
      timeout: 120_000,
    }, async () => {
      const { mountProduct, MountRefusal } = await mod();
      const f = await fresh(a, "broken");
      const before = await written(a);

      const brokenFetch = vi.fn(async (url: string) => {
        if (url === f.photoUrl) throw new Error("storage down");
        return fetchAsset(url);
      });
      const outcome = mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, {
        fetchAsset: brokenFetch,
        storeAsset,
      });
      await expect(outcome).rejects.toThrow(FAILED);
      await expect(outcome).rejects.toBeInstanceOf(MountRefusal);
      expect(storeAsset).not.toHaveBeenCalled();

      // The pass sees its clock run past its deadline.
      let t = Date.now();
      await expect(
        mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, {
          ...deps(),
          now: () => (t += 30_000),
        }),
      ).rejects.toThrow(FAILED);
      expect(storeAsset).not.toHaveBeenCalled();

      const down = vi.fn(async () => {
        throw new Error("storage down");
      });
      await expect(
        mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, {
          fetchAsset,
          storeAsset: down,
        }),
      ).rejects.toThrow(FAILED);
      expect(down).toHaveBeenCalledTimes(3);
      expect(await written(a)).toEqual(before);

      // Two failed tries and a third that lands: mounted.
      let tries = 0;
      const flaky = vi.fn(
        async (bytes: Uint8Array, mime: string, prefix: string) => {
          tries++;
          if (tries < 3) throw new Error("storage busy");
          return storeAsset(bytes, mime, prefix);
        },
      );
      const { outputUrl } = await mountProduct(
        a.as(a.ana),
        f.projectId,
        HERO,
        FIRST,
        {
          fetchAsset,
          storeAsset: flaky,
        },
      );
      expect(flaky).toHaveBeenCalledTimes(3);
      expect((await heroCard(f.projectId)).outputs).toEqual([outputUrl]);
    });

    it("a store that never answers is given up on, each try bounded: the maker's words, nothing written, and the studio's next mount goes on", {
      timeout: 60_000,
    }, async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "hung-store");
      const before = await written(a);
      const hung = vi.fn(() => new Promise<string>(() => {}));
      await expect(
        mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, {
          fetchAsset,
          storeAsset: hung,
          storeLimitMs: 50,
        }),
      ).rejects.toThrow(FAILED);
      expect(hung).toHaveBeenCalledTimes(3);
      expect(await written(a)).toEqual(before);
      // The slots it held are free again.
      const { outputUrl } = await mountProduct(
        a.as(a.ana),
        f.projectId,
        HERO,
        FIRST,
        deps(),
      );
      expect((await heroCard(f.projectId)).outputs).toEqual([outputUrl]);
    });

    it("a studio has one mount at a time: its second reads 'Kiln is already mounting a product; try again in a moment.'; another studio's goes on", {
      timeout: 120_000,
    }, async () => {
      const { mountProduct, MountRefusal } = await mod();
      const fa = await fresh(a, "guard-a");
      const fa2 = await fresh(a, "guard-a2");
      const fb = await fresh(b, "guard-b");
      const hold = held();
      const first = mountProduct(a.as(a.ana), fa.projectId, HERO, FIRST, {
        fetchAsset: hold.fetch,
        storeAsset,
      });
      try {
        await vi.waitFor(() => expect(hold.entered.yes).toBe(true));
        const beforeA = await written(a);
        const second = mountProduct(
          a.as(a.bob),
          fa2.projectId,
          HERO,
          FIRST,
          deps(),
        );
        await expect(second).rejects.toThrow(STUDIO_BUSY);
        await expect(second).rejects.toBeInstanceOf(MountRefusal);
        expect(storeAsset).not.toHaveBeenCalled();
        expect(await written(a)).toEqual(beforeA);
        // Studio B's mount goes on meanwhile.
        const other = await mountProduct(
          b.as(b.ana),
          fb.projectId,
          HERO,
          FIRST,
          deps(),
        );
        expect((await heroCard(fb.projectId)).outputs).toEqual([
          other.outputUrl,
        ]);
      } finally {
        hold.release();
      }
      const done = await first;
      expect((await heroCard(fa.projectId)).outputs).toEqual([done.outputUrl]);
    });

    it("a third mount on the server while two of any studios run reads 'Kiln is busy mounting other products; try again in a moment.', storing and writing nothing; once one ends, the next goes on", {
      timeout: 120_000,
    }, async () => {
      const { mountProduct, MountRefusal } = await mod();
      const fa = await fresh(a, "server-a");
      const fb = await fresh(b, "server-b");
      const fc = await fresh(c, "server-c");
      const holdA = held();
      const holdB = held();
      const runA = mountProduct(a.as(a.ana), fa.projectId, HERO, FIRST, {
        fetchAsset: holdA.fetch,
        storeAsset,
      });
      const runB = mountProduct(b.as(b.ana), fb.projectId, HERO, FIRST, {
        fetchAsset: holdB.fetch,
        storeAsset,
      });
      try {
        await vi.waitFor(() => {
          expect(holdA.entered.yes).toBe(true);
          expect(holdB.entered.yes).toBe(true);
        });
        const beforeC = await written(c);
        const third = mountProduct(
          c.as(c.ana),
          fc.projectId,
          HERO,
          FIRST,
          deps(),
        );
        await expect(third).rejects.toThrow(SERVER_BUSY);
        await expect(third).rejects.toBeInstanceOf(MountRefusal);
        expect(storeAsset).not.toHaveBeenCalled();
        expect(await written(c)).toEqual(beforeC);
        holdA.release();
        await runA;
        const next = await mountProduct(
          c.as(c.ana),
          fc.projectId,
          HERO,
          FIRST,
          deps(),
        );
        expect((await heroCard(fc.projectId)).outputs).toEqual([
          next.outputUrl,
        ]);
      } finally {
        holdA.release();
        holdB.release();
      }
      await runB;
    });

    it("a mount that fails or is refused after the guards releases both, so the studio's next mount goes on", {
      timeout: 120_000,
    }, async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "release");
      const broken = vi.fn(async () => {
        throw new Error("storage down");
      });
      // More than the server's two, one after the other.
      for (let i = 0; i < 3; i++) {
        await expect(
          mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, {
            fetchAsset: broken,
            storeAsset,
          }),
        ).rejects.toThrow(FAILED);
        await expect(
          mountProduct(
            a.as(a.ana),
            f.projectId,
            { destinationId: "etsy", slotKey: "detail" },
            FIRST,
            deps(),
          ),
        ).rejects.toThrow(
          "Only a frame set in a place has a setting of its own.",
        );
      }
      const { outputUrl } = await mountProduct(
        a.as(a.ana),
        f.projectId,
        HERO,
        FIRST,
        deps(),
      );
      expect((await heroCard(f.projectId)).outputs).toEqual([outputUrl]);
    });

    it("no transaction is open during the fetches or the pass", {
      timeout: 60_000,
    }, async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "no-tx");
      const events: string[] = [];
      const watchedFetch = vi.fn(async (url: string) => {
        events.push("fetch");
        const got = await fetchAsset(url);
        events.push("fetched");
        return got;
      });
      const watchedStore = vi.fn(
        async (bytes: Uint8Array, mime: string, prefix: string) => {
          events.push("store");
          return storeAsset(bytes, mime, prefix);
        },
      );
      const real = db.$transaction.bind(db);
      const spy = vi.spyOn(db, "$transaction").mockImplementation(((
        ...args: Parameters<typeof db.$transaction>
      ) => {
        events.push("tx");
        return (real as (...a: unknown[]) => unknown)(...args);
      }) as typeof db.$transaction);
      try {
        await mountProduct(a.as(a.ana), f.projectId, HERO, FIRST, {
          fetchAsset: watchedFetch,
          storeAsset: watchedStore,
        });
      } finally {
        spy.mockRestore();
      }
      expect(events.filter((e) => e === "fetch")).toHaveLength(4);
      const firstTx = events.indexOf("tx");
      expect(firstTx).toBeGreaterThan(-1);
      expect(firstTx).toBeGreaterThan(events.lastIndexOf("fetched"));
      expect(firstTx).toBeGreaterThan(events.lastIndexOf("store"));
    });

    it("a mount creates no job and no batch, needs no key, runs with the frame's provider blocked, and leaves the month, cap, person, project and provider-health figures as they were", {
      timeout: 60_000,
    }, async () => {
      const { mountProduct } = await mod();
      const { monthLimit } = await import("@/server/month-limit");
      const { projectSpend } = await import("@/server/generation-repository");
      const { providerHealth } = await import("@/server/provider-health");
      const { monthSpend } = await import("@/server/team");
      const f = await fresh(a, "free");
      const owner = a.as(a.ana);
      const person = { ...owner, slug: "s", name: "Studio" } as CurrentMaker;
      // The studio has no provider key: the frame's provider is blocked.
      expect(
        await db.providerKey.count({ where: { makerId: a.makerId } }),
      ).toBe(0);
      const figures = async () => ({
        jobs: await db.generationJob.count({ where: { makerId: a.makerId } }),
        batches: await db.generationBatch.count({
          where: { makerId: a.makerId },
        }),
        month: await monthLimit(owner),
        project: await projectSpend(owner, f.projectId),
        people: await monthSpend(person),
        health: await providerHealth(owner),
        cap: (await db.maker.findUniqueOrThrow({ where: { id: a.makerId } }))
          .monthlyCapCents,
      });
      const before = await figures();
      await mountProduct(owner, f.projectId, HERO, FIRST, deps());
      expect(await figures()).toEqual(before);
      expect(reached.calls).toBe(0);
    });

    it("a new mount of the same setting starts from the last one's choices; a new setting from zero, nothing in front, matched light", {
      timeout: 60_000,
    }, async () => {
      const { mountProduct, lastMount } = await mod();
      const f = await fresh(a, "again");
      expect(await lastMount(a.as(a.ana), f.projectId, "etsy.hero")).toBeNull();
      const choices = {
        nudge: { dx: 0.06, dy: -0.02, size: 0.04 },
        front: "nothing" as const,
        light: "photo" as const,
      };
      const { outputUrl } = await mountProduct(
        a.as(a.ana),
        f.projectId,
        HERO,
        choices,
        deps(),
      );
      const last = await lastMount(a.as(a.bob), f.projectId, "etsy.hero");
      expect(last).toMatchObject({
        outputUrl,
        settingJobId: f.settingJobId,
        choices,
      });
      expect(last?.record.nudge).toEqual(choices.nudge);
      expect(last?.record.light.mode).toBe("photo");
      expect(last?.record.light.gain).toEqual([1, 1, 1]);
      // A newer setting lands: the last mount is of the older one, so the
      // panel starts the new one from zero.
      const { jobId: newer } = await settingJob(a, {
        mode: MODE,
        projectId: f.projectId,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`again-newer-${stamp}`),
        marker: markerRecord("found", `again-newer-${stamp}`),
        finishedAt: new Date(Date.now() + 60_000),
      });
      const still = await lastMount(a.as(a.ana), f.projectId, "etsy.hero");
      expect(still?.settingJobId).toBe(f.settingJobId);
      expect(still?.settingJobId).not.toBe(newer);
      // Another studio reads no mount of this project.
      expect(await lastMount(b.as(b.ana), f.projectId, "etsy.hero")).toBeNull();
    });

    it("a mount is dated by the database's clock once it holds the project's lock, whatever the server's clock says", {
      timeout: 60_000,
    }, async () => {
      const { mountProduct } = await mod();
      const f = await fresh(a, "lock-wait");
      // Once the composite is stored, another transaction holds the
      // project's row for a while, so the mount's write waits for it, and
      // the server's clock runs an hour behind the database's.
      let released: Date | null = null;
      let holding: Promise<void> = Promise.resolve();
      const locking = vi.fn(
        async (bytes: Uint8Array, mime: string, prefix: string) => {
          let held = () => {};
          const ready = new Promise<void>((resolve) => {
            held = resolve;
          });
          holding = db.$transaction(
            async (tx) => {
              await tx.$queryRaw`
                SELECT "id" FROM "Project" WHERE "id" = ${f.projectId}
                FOR UPDATE`;
              held();
              await new Promise((resolve) => setTimeout(resolve, 400));
              const [{ at }] = await tx.$queryRaw<{ at: Date }[]>`
                SELECT clock_timestamp() AS "at"`;
              released = at;
            },
            { timeout: 10_000 },
          );
          await ready;
          const url = await storeAsset(bytes, mime, prefix);
          vi.useFakeTimers({ toFake: ["Date"] });
          vi.setSystemTime(Date.now() - 3_600_000);
          return url;
        },
      );
      let outputUrl = "";
      try {
        ({ outputUrl } = await mountProduct(
          a.as(a.ana),
          f.projectId,
          HERO,
          FIRST,
          { fetchAsset, storeAsset: locking },
        ));
      } finally {
        vi.useRealTimers();
      }
      await holding;
      const row = await db.productMount.findFirstOrThrow({
        where: { makerId: a.makerId, outputUrl },
      });
      expect(released).not.toBeNull();
      expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(
        (released as unknown as Date).getTime(),
      );
    });

    it("covering sent for a marker with fill 0.97 or more is recorded and mounted as nothing", {
      timeout: 60_000,
    }, async () => {
      const { mountProduct, lastMount } = await mod();
      const f = await fresh(a, "covering");
      const fill = (
        (
          await db.generationJob.findUniqueOrThrow({
            where: { id: f.settingJobId },
          })
        ).marker as { found?: { fill?: number } }
      ).found?.fill;
      expect(fill).toBeGreaterThanOrEqual(0.97);
      const { outputUrl } = await mountProduct(
        a.as(a.ana),
        f.projectId,
        HERO,
        { ...FIRST, front: "covering" },
        deps(),
      );
      const row = await db.productMount.findFirstOrThrow({
        where: { makerId: a.makerId, outputUrl },
      });
      expect(readMountRecord(row.record)?.front).toBe("nothing");
      expect(
        (await lastMount(a.as(a.ana), f.projectId, "etsy.hero"))?.choices.front,
      ).toBe("nothing");
    });
  },
);
