import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The data migration that moves video cards off Gemini Omni 1.1 Flash, run
// against a real, throwaway Postgres (see project-repository.db.test.ts for
// the setup). Its SQL runs inside a transaction that is always rolled back,
// so no other test's rows are ever changed; only this file's rows are read.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

const MIGRATION = new URL(
  "../../../prisma/migrations/20261211120000_omni_video_cards_to_1_2/migration.sql",
  import.meta.url,
);

class RolledBack extends Error {}

describe.skipIf(!enabled)(
  "Omni 1.1 video cards move to 1.2 (database)",
  async () => {
    const { db } = await import("@/lib/db");
    type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

    const slug = `omni-migration-${Date.now()}`;
    let makerId = "";
    let projectId = "";

    const omni11 = {
      provider: "google",
      model: "gemini-omni-1.1-flash",
      resolution: "720p",
      aspect: "16:9",
      seed: 41,
      guidance: 7.5,
      strength: 0.65,
    };
    const video = { durationSec: 5, motion: "light", startFrameAssetId: null };
    const card = (cardId: string, type: string, model: object) => ({
      projectId,
      cardId,
      masterAssetId: "m",
      recipeId: "etsy-listing@etsy",
      type,
      direction: cardId,
      fields: {},
      references: [],
      model,
      video: type === "video" ? video : undefined,
      outputs: ["https://x/made-on-1-1.mp4"],
      status: "done",
      sortOrder: 0,
    });

    beforeAll(async () => {
      const maker = await db.maker.create({
        data: { slug, name: "Omni migration test", monthlyCapCents: 100 },
      });
      makerId = maker.id;
      const project = await db.project.create({
        data: {
          makerId,
          name: "Omni migration test",
          type: "launch",
          phase: "generation",
          plan: { destinations: [] },
        },
      });
      projectId = project.id;
      await db.card.createMany({
        data: [
          card("etsy.video", "video", omni11),
          // An image card that names the old id, and a video on another model.
          card("etsy.hero", "image", { ...omni11, aspect: "1:1" }),
          card("shop.video", "video", {
            ...omni11,
            model: "veo-3.1-fast-generate-preview",
          }),
        ],
      });
      await db.generationJob.create({
        data: {
          makerId,
          projectId,
          cardId: "etsy.video",
          mode: "mock",
          status: "done",
          maxAttempts: 2,
          estimateMicros: 517_000,
          request: { kind: "video", model: omni11 },
        },
      });
    });

    afterAll(async () => {
      await db.generationJob.deleteMany({ where: { makerId } });
      await db.project.deleteMany({ where: { makerId } });
      await db.maker.delete({ where: { id: makerId } });
    });

    // Runs the migration's SQL, reads this file's rows inside the same
    // transaction, then rolls everything back.
    async function migrated<T>(read: (tx: Tx) => Promise<T>): Promise<T> {
      const sql = readFileSync(MIGRATION, "utf8");
      let seen: T | undefined;
      await db
        .$transaction(async (tx) => {
          await tx.$executeRawUnsafe(sql);
          seen = await read(tx);
          throw new RolledBack();
        })
        .catch((error: unknown) => {
          if (!(error instanceof RolledBack)) throw error;
        });
      return seen as T;
    }

    const cardOf = (tx: Tx, cardId: string) =>
      tx.card.findUniqueOrThrow({
        where: { projectId_cardId: { projectId, cardId } },
      });

    it("moves a video card on Omni 1.1 Flash to 1.2, keeping its resolution, aspect, seed and length", async () => {
      const after = await migrated((tx) => cardOf(tx, "etsy.video"));
      expect(after.model).toEqual({
        ...omni11,
        model: "gemini-omni-1.2-flash",
      });
      expect(after.video).toEqual(video);
      expect(after.outputs).toEqual(["https://x/made-on-1-1.mp4"]);
    });

    it("leaves an image card and a video card on another model as they were", async () => {
      const [hero, other, jobs] = await migrated((tx) =>
        Promise.all([
          cardOf(tx, "etsy.hero"),
          cardOf(tx, "shop.video"),
          tx.generationJob.findMany({ where: { makerId } }),
        ]),
      );
      expect(hero.model).toEqual({ ...omni11, aspect: "1:1" });
      expect(other.model).toEqual({
        ...omni11,
        model: "veo-3.1-fast-generate-preview",
      });
      // Job history keeps the model that made it.
      expect(jobs.map((j) => j.request)).toEqual([
        { kind: "video", model: omni11 },
      ]);
    });
  },
);
