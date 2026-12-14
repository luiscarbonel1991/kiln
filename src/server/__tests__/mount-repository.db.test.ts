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
const NO_CUTOUT =
  "Cut out your product's photo first, on its page; it is free.";
const IN_QUEUE =
  "This frame has a take in the queue; mount your product when it lands.";
const STUDIO_BUSY =
  "Kiln is already mounting a product; try again in a moment.";
const SERVER_BUSY =
  "Kiln is busy mounting other products; try again in a moment.";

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
  },
);
