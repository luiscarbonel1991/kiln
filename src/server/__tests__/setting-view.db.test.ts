import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saveRealism } from "@/server/__tests__/fixtures/realism-project";
import {
  closeSettingStudio,
  MASK_URL,
  markerRecord,
  plannedProject,
  productlessProject,
  SETTING_URL,
  settingJob,
  settingProduct,
  settingRequest,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";

// What the board page is handed about each frame's setting
// (frameSettings), against the throwaway Postgres: a studio of its own with
// an owner (Ana) and a member (Bob), setting rows written straight into the
// table in a mode no worker claims. The props are checked, not the markup.
const mode = vi.hoisted(() => ({ current: "live" as "live" | "mock" }));
vi.mock("@/providers/mode", async (original) => ({
  ...(await original<typeof import("@/providers/mode")>()),
  providerMode: () => mode.current,
}));

// The key and the cut-out table as they are, with how often each is read.
const keys = vi.hoisted(() => ({ present: false }));
vi.mock("@/providers/keys", async (original) => {
  const real = await original<typeof import("@/providers/keys")>();
  return {
    ...real,
    hasProviderKey: (id: Parameters<typeof real.hasProviderKey>[0]) =>
      keys.present || real.hasProviderKey(id),
  };
});
const cutouts = vi.hoisted(() => ({
  off: false,
  // This Kiln runs its local model, and whether the model's file is here.
  local: false,
  modelPresent: true,
  reads: [] as string[],
}));
vi.mock("@/server/cutout/model-file", async (original) => ({
  ...(await original<typeof import("@/server/cutout/model-file")>()),
  modelPresent: async () => cutouts.modelPresent,
}));
vi.mock("@/server/cutout-repository", async (original) => {
  const real = await original<typeof import("@/server/cutout-repository")>();
  return {
    ...real,
    cutoutOf: (...args: Parameters<typeof real.cutoutOf>) => {
      cutouts.reads.push(args[1]);
      return real.cutoutOf(...args);
    },
  };
});
// Cut-outs can be switched off on this Kiln.
vi.mock("@/server/cutout/mode", async (original) => {
  const real = await original<typeof import("@/server/cutout/mode")>();
  return {
    ...real,
    cutoutMode: () =>
      cutouts.off ? "off" : cutouts.local ? "local" : real.cutoutMode(),
    currentSegmenterId: () => (cutouts.off ? null : real.currentSegmenterId()),
  };
});

const MODE = "setting-view-test";
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

describe.skipIf(!enabled)(
  "a frame's setting as the board is handed it (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const { frameSettings } = await import("@/server/setting-view");
    const { settingCardIds, settingFrames } = await import("@/domain/plan");
    const { slotCardId } = await import("@/domain/plan");
    const { ProjectPlan } = await import("@/domain/plan");
    const { takeEstimate } = await import("@/domain/model-routing");

    let a: Studio;
    let projectId = "";
    let bare = "";
    const stamp = Date.now();
    const found = markerRecord("found", `view-${stamp}`);
    const jobIds: string[] = [];
    const usable = [
      { provider: "openai" as const, keyPresent: true, lastError: null },
      { provider: "google" as const, keyPresent: true, lastError: null },
    ];
    const noOpenAi = [
      { provider: "openai" as const, keyPresent: false, lastError: null },
      { provider: "google" as const, keyPresent: true, lastError: null },
    ];

    beforeAll(async () => {
      a = await openStudio(`setv-${stamp}`);
      const product = await settingProduct(a, `SETV-${stamp}`);
      projectId = await plannedProject(a, product);
      bare = await productlessProject(a, product);
      // The hero's setting landed and its marker was found; the in-use's
      // failed; the lifestyle has none.
      jobIds.push(
        (
          await settingJob(a, {
            mode: MODE,
            projectId,
            cardId: "setting:etsy.hero",
            status: "done",
            outputUrl: SETTING_URL(`view-${stamp}`),
            marker: found,
            request: {
              kind: "setting",
              prompt: `A real photograph of a place, secret-prompt-${stamp}`,
              negative: "text",
              model: {
                provider: "openai",
                model: "gpt-image-2",
                aspect: "1:1",
                size: "2k",
              },
            },
          })
        ).jobId,
        (
          await settingJob(a, {
            mode: MODE,
            projectId,
            cardId: "setting:etsy.in-use",
            status: "failed",
            error: "OpenAI rejected the API key (401).",
          })
        ).jobId,
      );
    });
    afterAll(async () => {
      await closeSettingStudio(a);
    });

    it("the board is handed the setting's address, outline, sentence and price, never its mask, request, prompt or job", async () => {
      mode.current = "live";
      const settings = await frameSettings(a.as(a.ana), projectId, {
        notes: usable,
        ask: null,
        route: null,
      });
      const hero = settings["etsy.hero"];
      expect(hero).toMatchObject({
        state: "found",
        button: "Setting · marker found",
        image: { url: SETTING_URL(`view-${stamp}`), width: 1600, height: 2000 },
        outline: (found.found as { corners: unknown }).corners,
        make: "Make another setting",
        replaces: true,
        // The hero stands on a plain backdrop, and the line says so.
        sizeLine: "marker 5 x 3 in · facing the camera · on a plain backdrop",
      });
      expect(hero.lines).toContain("Kiln found where your product goes.");
      // When each frame's latest setting ended, whatever became of it.
      const ended = async (cardId: string) =>
        (
          await db.generationJob.findFirstOrThrow({
            where: { projectId, cardId },
            orderBy: { finishedAt: "desc" },
          })
        ).finishedAt?.toISOString();
      expect(hero.ended).toBe(await ended("setting:etsy.hero"));
      expect(settings["etsy.in-use"]).toMatchObject({
        state: "failed",
        ended: await ended("setting:etsy.in-use"),
      });
      expect(settings["etsy.lifestyle"]).toMatchObject({
        state: "none",
        ended: null,
      });

      // The price is the frame's model at 2K along no route, with no look.
      const card = await db.card.findUniqueOrThrow({
        where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
      });
      const model = card.model as Parameters<typeof takeEstimate>[0];
      const slot = ProjectPlan.parse(
        (await db.project.findUniqueOrThrow({ where: { id: projectId } })).plan,
      )
        .destinations.find((d) => d.destinationId === "etsy")
        ?.slots.find((s) => s.key === "hero");
      const price = takeEstimate(
        { ...model, aspect: slot?.aspect ?? model.aspect, size: "2k" },
        0,
        null,
      );
      expect(hero.price).toEqual({ typical: price?.typical, max: price?.max });

      const sent = JSON.stringify(settings);
      expect(sent).not.toContain("masks/");
      expect(sent).not.toContain(MASK_URL(`view-${stamp}`));
      expect(sent).not.toContain("secret-prompt");
      expect(sent).not.toContain("colour-1");
      for (const id of jobIds) expect(sent).not.toContain(id);
      expect(sent).not.toMatch(/"(request|prompt|negative|jobId|maskUrl)"/);
    });

    it("an owner and a member are handed the same setting and price; only a refusal's words differ", async () => {
      mode.current = "live";
      const owner = await frameSettings(a.as(a.ana), projectId, {
        notes: usable,
        ask: null,
        route: null,
      });
      const member = await frameSettings(a.as(a.bob), projectId, {
        notes: usable,
        ask: "Ana",
        route: null,
      });
      expect(member["etsy.hero"]).toEqual(owner["etsy.hero"]);
      expect(member["etsy.lifestyle"]).toEqual(owner["etsy.lifestyle"]);
      // A failure the provider gave: each in their own words.
      expect(owner["etsy.in-use"].state).toBe("failed");
      expect(member["etsy.in-use"].state).toBe("failed");
      expect(member["etsy.in-use"].lines).not.toEqual(
        owner["etsy.in-use"].lines,
      );
      expect(member["etsy.in-use"].lines.join(" ")).toContain("ask Ana");

      // With no OpenAI key in reach a frame with no setting is blocked, in
      // each reader's words, and offers no button.
      const ownerBlocked = await frameSettings(a.as(a.ana), projectId, {
        notes: noOpenAi,
        ask: null,
        route: null,
      });
      const memberBlocked = await frameSettings(a.as(a.bob), projectId, {
        notes: noOpenAi,
        ask: "Ana",
        route: null,
      });
      expect(ownerBlocked["etsy.lifestyle"]).toMatchObject({
        state: "none",
        make: null,
      });
      expect(ownerBlocked["etsy.lifestyle"].lines).toContain(
        "OpenAI has no API key: add one in Settings → Providers, or pick a Google model.",
      );
      expect(memberBlocked["etsy.lifestyle"].lines).toContain(
        "You have no access to an OpenAI key; ask Ana, or pick a Google model.",
      );
      // A landed or failed setting offers no paid button either.
      for (const blocked of [ownerBlocked, memberBlocked]) {
        expect(blocked["etsy.hero"]).toMatchObject({
          state: "found",
          make: null,
          replaces: false,
        });
        expect(blocked["etsy.in-use"]).toMatchObject({
          state: "failed",
          make: null,
        });
      }
      expect(ownerBlocked["etsy.in-use"].providers).toBe("/settings#providers");
      expect(memberBlocked["etsy.in-use"].providers).toBeNull();
      // Only the owner is handed where the key goes.
      expect(ownerBlocked["etsy.lifestyle"].providers).toBe(
        "/settings#providers",
      );
      expect(memberBlocked["etsy.lifestyle"].providers).toBeNull();
      expect(memberBlocked["etsy.lifestyle"].price).toEqual(
        ownerBlocked["etsy.lifestyle"].price,
      );

      // A mock run blocks nothing.
      mode.current = "mock";
      const mock = await frameSettings(a.as(a.bob), projectId, {
        notes: noOpenAi,
        ask: "Ana",
        route: null,
      });
      expect(mock["etsy.lifestyle"].make).toBe("Make the setting");
      mode.current = "live";
    });

    it("a project with no product has no settings; a frame not set in a place has none", async () => {
      expect(await frameSettings(a.as(a.ana), bare)).toEqual({});
      const settings = await frameSettings(a.as(a.ana), projectId);
      const plan = ProjectPlan.parse(
        (await db.project.findUniqueOrThrow({ where: { id: projectId } })).plan,
      );
      const expected = settingFrames(plan)
        .map((f: { destinationId: string; slotKey: string }) =>
          slotCardId(f.destinationId, f.slotKey),
        )
        .sort();
      expect(Object.keys(settings).sort()).toEqual(expected);
      expect(settingCardIds(plan).length).toBeGreaterThan(0);
      for (const notInPlace of [
        "etsy.detail",
        "etsy.gift",
        "etsy.colours",
        "etsy.video",
        "instagram.story",
        "instagram.post",
        "instagram.in-place",
      ]) {
        expect(settings[notInPlace]).toBeUndefined();
      }
    });

    it("another studio's project is handed no settings", async () => {
      const other = await openStudio(`setv-other-${stamp}`);
      try {
        expect(await frameSettings(other.as(other.ana), projectId)).toEqual({});
      } finally {
        await closeSettingStudio(other);
      }
    });
  },
);

describe.skipIf(!enabled)(
  "the mount section as the board is handed it (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const { frameSettings } = await import("@/server/setting-view");
    const { askedOf, cutoutRow, markedSetting, mountRecord, settingBytes } =
      await import("@/server/__tests__/fixtures/mount-project");
    const { currentSegmenterId } = await import("@/server/cutout/mode");

    let a: Studio;
    let b: Studio;
    let projectId = "";
    let settingId = "";
    let cutoutId = "";
    let mountId = "";
    const stamp = Date.now();
    const photoUrl = `https://stub.local/products/mount-view-${stamp}.png`;
    const maskUrl = `https://stub.local/masks/mount-view-${stamp}.png`;
    const cutoutMask = `https://stub.local/cutouts/mount-view-${stamp}.png`;
    const mounted = `https://stub.local/mounts/mount-view-${stamp}.png`;
    const notes = [
      { provider: "openai" as const, keyPresent: true, lastError: null },
      { provider: "google" as const, keyPresent: true, lastError: null },
    ];

    beforeAll(async () => {
      mode.current = "live";
      a = await openStudio(`mntv-a-${stamp}`);
      b = await openStudio(`mntv-b-${stamp}`);
      const product = await settingProduct(a, `MNTV-${stamp}`, {
        source: { kind: "photo", assetUrl: photoUrl },
      });
      projectId = await plannedProject(a, product);
      const { marker } = markedSetting(
        settingBytes("wall"),
        askedOf(5, 3),
        maskUrl,
      );
      settingId = (
        await settingJob(a, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.hero",
          status: "done",
          outputUrl: SETTING_URL(`mount-view-${stamp}`),
          marker: marker as unknown as Parameters<
            typeof settingJob
          >[1]["marker"],
        })
      ).jobId;
      await settingJob(a, {
        mode: MODE,
        projectId,
        cardId: "setting:etsy.in-use",
        status: "done",
        outputUrl: SETTING_URL(`mount-view-missing-${stamp}`),
        marker: markerRecord("missing"),
      });
      cutoutId = await cutoutRow(a, {
        productId: product.id,
        photoUrl,
        status: "done",
        segmenter: currentSegmenterId() ?? "fake",
        maskUrl: cutoutMask,
      });
      mountId = (
        await db.productMount.create({
          data: {
            makerId: a.makerId,
            projectId,
            cardId: "etsy.hero",
            settingJobId: settingId,
            cutoutId,
            outputUrl: mounted,
            record: mountRecord({
              setting: {
                jobId: settingId,
                model: { provider: "openai", model: "gpt-image-2" },
                costMicros: 61_000,
              },
              cutout: {
                id: cutoutId,
                segmenter: currentSegmenterId() ?? "fake",
                photoUrl,
              },
              nudge: { dx: 0.06, dy: -0.02, size: 0.04 },
              front: "nothing",
              light: { mode: "photo", gain: [1, 1, 1] },
              warnings: ["small-at-1k"],
            }),
          },
        })
      ).id;
      await db.card.update({
        where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
        data: { outputs: [mounted], status: "done" },
      });
    });
    afterAll(async () => {
      await closeSettingStudio(a);
      await closeSettingStudio(b);
    });

    const settingsOf = (studio: Studio, person: Studio["ana"], id: string) =>
      frameSettings(studio.as(person), id, { notes, ask: null, route: null });

    it("an owner and a member are handed the same mount section", async () => {
      const owner = await settingsOf(a, a.ana, projectId);
      const member = await settingsOf(a, a.bob, projectId);
      expect(owner["etsy.hero"].mount).not.toBeNull();
      expect(member["etsy.hero"].mount).toEqual(owner["etsy.hero"].mount);
    });

    it("a mounted frame is handed its nudge in hundredths, its front and its light, and its warnings in words", async () => {
      const hero = (await settingsOf(a, a.ana, projectId))["etsy.hero"];
      expect(hero.mount).toMatchObject({
        state: "mounted",
        lines: ["Your product is mounted: it is this frame's take now."],
        steps: true,
        light: "photo",
        nudge: { dx: 6, dy: -2, size: 4 },
        warnings: [
          "This setting is 1K and your product fills less than a quarter of it; a 2K setting keeps it sharper.",
        ],
      });
      // A marker found and not covered (fill 0.97 or more): no front choice.
      expect(hero.mount?.front).toBeNull();
      // The panel shows the take, at the size it was composed at.
      expect(hero.mountedTake).toEqual({
        url: mounted,
        width: 2000,
        height: 2500,
      });
    });

    it("a frame whose setting is not found has no mount section", async () => {
      const settings = await settingsOf(a, a.ana, projectId);
      expect(settings["etsy.in-use"].state).toBe("missing");
      expect(settings["etsy.in-use"].mount).toBeNull();
      expect(settings["etsy.lifestyle"].mount).toBeNull();
    });

    it("what the browser is handed holds no mask or cut-out address, no photo address, no job, cut-out or mount id and no record", async () => {
      const sent = JSON.stringify(await settingsOf(a, a.bob, projectId));
      for (const hidden of [
        "masks/",
        "cutouts/",
        photoUrl,
        settingId,
        cutoutId,
        mountId,
        '"settingJobId"',
        '"cutoutId"',
        '"record"',
        '"gain"',
        '"segmenter"',
      ]) {
        expect(sent).not.toContain(hidden);
      }
    });

    it("another studio's project is handed nothing", async () => {
      expect(await settingsOf(b, b.ana, projectId)).toEqual({});
    });

    it("a photo product's frames say when the setting is seen from above (the slot's stop before one is made, the landed one's after) and when the model makes 1K", async () => {
      const CAMERA =
        "Seen from above, your front photo may not sit right in this setting; set the camera to eye level.";
      const ONE_K =
        "This model makes the setting at 1K; your product will be sharper on a 2K model.";
      const { ProjectPlan, withSlotTuning } = await import("@/domain/plan");
      const product = await settingProduct(a, `MNTV-CAM-${stamp}`, {
        source: { kind: "photo", assetUrl: photoUrl },
      });
      const project = await plannedProject(a, product);
      // The lifestyle (no setting yet) and the in-use are tuned to look down.
      let plan = ProjectPlan.parse(
        (await db.project.findUniqueOrThrow({ where: { id: project } })).plan,
      );
      for (const slotKey of ["lifestyle", "in-use"]) {
        plan = withSlotTuning(
          plan,
          { destinationId: "etsy", slotKey },
          { knob: "camera", stop: "above" },
        );
      }
      await db.project.update({
        where: { id: project },
        data: { plan: plan as unknown as object },
      });
      // The hero's setting was asked from above; the in-use's at eye level.
      const { marker } = markedSetting(
        settingBytes("wall"),
        askedOf(5, 3, { camera: "above" }),
        maskUrl,
      );
      await settingJob(a, {
        mode: MODE,
        projectId: project,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`mount-view-above-${stamp}`),
        marker: marker as unknown as Parameters<typeof settingJob>[1]["marker"],
      });
      await settingJob(a, {
        mode: MODE,
        projectId: project,
        cardId: "setting:etsy.in-use",
        status: "done",
        outputUrl: SETTING_URL(`mount-view-eye-${stamp}`),
        marker: markerRecord("missing"),
      });
      // The lifestyle and the in-use are made on a model that makes 1K only.
      for (const cardId of ["etsy.lifestyle", "etsy.in-use"]) {
        const card = await db.card.findUniqueOrThrow({
          where: { projectId_cardId: { projectId: project, cardId } },
        });
        await db.card.update({
          where: { projectId_cardId: { projectId: project, cardId } },
          data: {
            model: {
              ...(card.model as Record<string, unknown>),
              provider: "google",
              model: "gemini-3.1-flash-lite-image",
            },
          },
        });
      }

      const settings = await settingsOf(a, a.ana, project);
      const lifestyle = settings["etsy.lifestyle"];
      expect(lifestyle.state).toBe("none");
      expect(lifestyle.lines).toContain(CAMERA);
      expect(lifestyle.lines).toContain(ONE_K);
      // Landed, the setting's own ask decides, not the slot's stop.
      const inUse = settings["etsy.in-use"];
      expect(inUse.state).toBe("missing");
      expect(inUse.lines).not.toContain(CAMERA);
      expect(inUse.lines).toContain(ONE_K);
      const hero = settings["etsy.hero"];
      expect(hero.state).toBe("found");
      expect(hero.lines).toContain(CAMERA);
      // A new setting is warned of the frame as it is now: the hero's camera
      // is at eye level, the others' look down.
      expect(hero.ahead).toEqual([]);
      expect(inUse.ahead).toEqual([CAMERA, ONE_K]);
      expect(lifestyle.ahead).toEqual([CAMERA, ONE_K]);
      // One that failed is asked for again with the same warnings.
      await settingJob(a, {
        mode: MODE,
        projectId: project,
        cardId: "setting:etsy.lifestyle",
        status: "failed",
      });
      const failed = (await settingsOf(a, a.ana, project))["etsy.lifestyle"];
      expect(failed.state).toBe("failed");
      expect(failed.ahead).toEqual([CAMERA, ONE_K]);
    });

    it("a marker seen from an angle: with the camera at eye level it does not say to set it, and after the camera is moved the sentence follows, on the panel, at the foot and to a click", async () => {
      const DOWN =
        "Kiln sees this marker from an angle, and your photo was taken from the front, so it would not sit right. Set the camera to eye level, then make another scene.";
      const LEVEL =
        "Kiln sees this marker from an angle, and your photo was taken from the front, so it would not sit right. Make another scene.";
      const { withSlotTuning } = await import("@/domain/plan");
      const { retuneSlot } = await import("@/server/slot-tuning");
      const { mountProduct } = await import("@/server/mount-repository");
      const { composedPanel } = await import("@/lib/composed-step");
      const HERO = { destinationId: "etsy", slotKey: "hero" };
      const product = await settingProduct(a, `MNTV-EYE-${stamp}`, {
        source: { kind: "photo", assetUrl: photoUrl },
      });
      const project = await plannedProject(a, product);
      await saveRealism(project, { project: "composed" });
      await cutoutRow(a, {
        productId: product.id,
        photoUrl,
        status: "done",
        segmenter: currentSegmenterId() ?? "fake",
        maskUrl: cutoutMask,
      });
      // A setting asked for from a little above, its marker's bottom edge
      // drawn 6 % shorter than the top.
      const { marker } = markedSetting(
        settingBytes("wall"),
        askedOf(5, 3, { camera: "above" }),
        maskUrl,
      );
      if (!marker.found) throw new Error("no marker");
      const { tl, tr, br, bl } = marker.found.corners;
      const skewed = {
        ...marker,
        found: {
          ...marker.found,
          corners: {
            tl,
            tr,
            br: [br[0] - 7, br[1]],
            bl: [bl[0] + 7, bl[1]],
          },
        },
      };
      await settingJob(a, {
        mode: MODE,
        projectId: project,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`mount-view-angle-${stamp}`),
        marker: skewed as unknown as Parameters<typeof settingJob>[1]["marker"],
      });

      // The frame's camera as it is now decides, whatever the setting was
      // asked for with. Moved as the board moves it.
      for (const [stop, words] of [
        ["above", DOWN],
        ["eye", LEVEL],
        ["overhead", DOWN],
        [null, LEVEL],
      ] as const) {
        await retuneSlot(a.as(a.ana), project, HERO, (plan) =>
          withSlotTuning(plan, HERO, { knob: "camera", stop }),
        );
        for (const person of [a.ana, a.bob]) {
          const hero = (await settingsOf(a, person, project))["etsy.hero"];
          expect(hero.refusal).toBe("angle");
          expect(hero.mount, String(stop)).toMatchObject({
            state: "refused",
            lines: [words],
            start: null,
          });
          const { footer } = composedPanel({
            reference: true,
            inBatch: false,
            photo: true,
            setting: hero,
            hasTake: false,
            view: { state: "queued", failed: false },
            blocked: null,
            fits: () => true,
            ask: null,
          });
          expect(footer.lines, String(stop)).toEqual([words]);
        }
        await expect(
          mountProduct(a.as(a.ana), project, HERO, {
            nudge: { dx: 0, dy: 0, size: 0 },
            front: "nothing",
            light: "matched",
          }),
        ).rejects.toThrow(words);
      }
      // Set to Generated, its button is still the setting's.
      await saveRealism(project, { project: "generated" });
      expect(
        (await settingsOf(a, a.ana, project))["etsy.hero"].mount?.lines,
      ).toEqual([LEVEL.replace("another scene", "another setting")]);
    });

    it("a newer setting that lands after a mount starts from zero: the button, what it replaces, no steps", async () => {
      const product = await settingProduct(a, `MNTV-NEW-${stamp}`, {
        source: { kind: "photo", assetUrl: photoUrl },
      });
      const project = await plannedProject(a, product);
      const newCutout = await cutoutRow(a, {
        productId: product.id,
        photoUrl,
        status: "done",
        segmenter: currentSegmenterId() ?? "fake",
        maskUrl: cutoutMask,
      });
      const { marker } = markedSetting(
        settingBytes("wall"),
        askedOf(5, 3),
        maskUrl,
      );
      const asMarker = marker as unknown as Parameters<
        typeof settingJob
      >[1]["marker"];
      const older = (
        await settingJob(a, {
          mode: MODE,
          projectId: project,
          cardId: "setting:etsy.hero",
          status: "done",
          outputUrl: SETTING_URL(`mount-view-older-${stamp}`),
          marker: asMarker,
          finishedAt: new Date(Date.now() - 60_000),
        })
      ).jobId;
      const take = `https://stub.local/mounts/mount-view-older-${stamp}.png`;
      await db.productMount.create({
        data: {
          makerId: a.makerId,
          projectId: project,
          cardId: "etsy.hero",
          settingJobId: older,
          cutoutId: newCutout,
          outputUrl: take,
          record: mountRecord({
            setting: {
              jobId: older,
              model: { provider: "openai", model: "gpt-image-2" },
              costMicros: 61_000,
            },
            nudge: { dx: 0.06, dy: -0.02, size: 0.04 },
            front: "nothing",
            light: { mode: "photo", gain: [1, 1, 1] },
            warnings: ["small-at-1k"],
          }),
        },
      });
      await db.card.update({
        where: {
          projectId_cardId: { projectId: project, cardId: "etsy.hero" },
        },
        data: { outputs: [take], status: "done" },
      });
      // Mounted on the older setting, the frame reads as mounted.
      const before = (await settingsOf(a, a.ana, project))["etsy.hero"];
      expect(before.mount?.state).toBe("mounted");

      // A newer setting lands; the frame's take is still the old mount.
      await settingJob(a, {
        mode: MODE,
        projectId: project,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`mount-view-newer-${stamp}`),
        marker: asMarker,
      });
      const after = (await settingsOf(a, a.ana, project))["etsy.hero"];
      expect(after.image?.url).toBe(SETTING_URL(`mount-view-newer-${stamp}`));
      expect(after.mountedTake).toBeNull();
      expect(after.mount).toMatchObject({
        state: "ready",
        start: "Mount my product",
        replaces: "It replaces this frame's take.",
        steps: false,
        front: null,
        light: null,
        nudge: { dx: 0, dy: 0, size: 0 },
        warnings: [],
      });
      expect(after.mount?.lines).toEqual([
        "Kiln lays your own photo over the marker at its real size, matches the light and adds a contact shadow. Free.",
      ]);
    });

    it("a frame with a take in the queue is handed no mount until it lands", async () => {
      await settingJob(a, {
        mode: MODE,
        projectId,
        cardId: "etsy.hero",
        status: "queued",
      });
      const hero = (await settingsOf(a, a.ana, projectId))["etsy.hero"];
      expect(hero.mount).toMatchObject({
        state: "busy",
        lines: [
          "This frame has a take in the queue; mount your product when it lands.",
        ],
        start: null,
        steps: false,
      });
      // Another studio's queue says nothing of this one's frames.
      expect(await settingsOf(b, b.ana, projectId)).toEqual({});
    });
  },
);

describe.skipIf(!enabled)(
  "a composed frame's setting as the board is handed it (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const { frameSettings } = await import("@/server/setting-view");
    const { estimateSetting } = await import("@/server/generation-queue");
    const { recordKeyCheck } = await import("@/server/generation-repository");
    const { proposeRoutes, roleRoute, takeEstimate } = await import(
      "@/domain/model-routing"
    );
    const { fromMicros } = await import("@/domain/generation-cost");
    const { getMakerModels, getMakerRoutes, saveMakerRoutes } = await import(
      "@/server/maker-repository"
    );
    const { currentSegmenterId } = await import("@/server/cutout/mode");
    const { cutoutRow } = await import(
      "@/server/__tests__/fixtures/mount-project"
    );

    let a: Studio;
    const stamp = Date.now();
    const HERO_KEY = "etsy.hero";
    const COMPOSABLE = [
      "etsy.hero",
      "etsy.in-use",
      "etsy.lifestyle",
      "instagram.hook",
    ];
    const notes = [
      { provider: "openai" as const, keyPresent: true, lastError: null },
      { provider: "google" as const, keyPresent: true, lastError: null },
    ];
    let sku = 0;
    const fresh = async (
      choice: Parameters<typeof saveRealism>[1] = {},
      over: Record<string, unknown> = {},
    ) => {
      const photoUrl = `https://stub.local/products/composed-${stamp}-${++sku}.png`;
      const product = await settingProduct(a, `CMPV-${stamp}-${sku}`, {
        source: { kind: "photo", assetUrl: photoUrl },
        ...over,
      });
      const projectId = await plannedProject(a, product);
      await saveRealism(projectId, choice);
      cutouts.reads = [];
      return { product, projectId, photoUrl };
    };
    const settingsOf = (projectId: string, person = a.ana) =>
      frameSettings(a.as(person), projectId, {
        notes,
        ask: person === a.ana ? null : "Ana",
        route: null,
      });

    beforeAll(async () => {
      mode.current = "live";
      keys.present = true;
      a = await openStudio(`cmpv-${stamp}`);
    });
    afterAll(async () => {
      keys.present = false;
      await closeSettingStudio(a);
    });

    it("a composed frame reads the cut-out before any setting exists", async () => {
      const { product, projectId, photoUrl } = await fresh({
        project: "composed",
      });
      // Never cut out: said, and read once for the project, not per frame.
      let settings = await settingsOf(projectId);
      for (const frame of COMPOSABLE) {
        expect(settings[frame], frame).toMatchObject({
          state: "none",
          cutout: { state: "none", reason: null },
        });
      }
      expect(cutouts.reads).toEqual([product.id]);

      const id = await cutoutRow(a, {
        productId: product.id,
        photoUrl,
        status: "queued",
        segmenter: currentSegmenterId() ?? "fake",
      });
      for (const [data, cutout] of [
        [{ status: "running" }, { state: "running", reason: null }],
        [
          { status: "failed", error: "timeout", finishedAt: new Date() },
          { state: "failed", reason: "timeout" },
        ],
        [
          {
            status: "done",
            error: null,
            maskUrl: `https://stub.local/cutouts/composed-${stamp}.png`,
            finishedAt: new Date(),
          },
          { state: "done", reason: null },
        ],
      ] as const) {
        await db.photoCutout.update({ where: { id }, data });
        settings = await settingsOf(projectId, a.bob);
        expect(settings["etsy.hero"]).toMatchObject({ cutout });
      }
      // Its state and why, never the row, the mask or the photo's address.
      const sent = JSON.stringify(settings);
      for (const hidden of [id, photoUrl, "cutouts/", '"segmenter"']) {
        expect(sent).not.toContain(hidden);
      }
    });

    it("a marker already found reads the cut-out once, whatever the dial", async () => {
      const { product, projectId } = await fresh({ project: "composed" });
      await settingJob(a, {
        mode: MODE,
        projectId,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`composed-${stamp}`),
        marker: markerRecord("found", `composed-${stamp}`),
      });
      const settings = await settingsOf(projectId);
      expect(settings["etsy.hero"]).toMatchObject({
        state: "found",
        cutout: { state: "none" },
      });
      expect(cutouts.reads).toEqual([product.id]);
    });

    it("a project with no composed frame reads no cut-out", async () => {
      const { projectId } = await fresh();
      await settingsOf(projectId);
      expect(cutouts.reads).toEqual([]);
      // Nor one whose only composed frame is switched off.
      const off = await fresh({ frames: { "etsy.hero": "composed" } });
      const { setSlotOff } = await import("@/server/project-repository");
      await setSlotOff(
        a.as(a.ana),
        off.projectId,
        { destinationId: "etsy", slotKey: "hero" },
        true,
      );
      await settingsOf(off.projectId);
      expect(cutouts.reads).toEqual([]);
    });

    it("cut-outs off, or a product not made from a photo, are said with nothing read", async () => {
      cutouts.off = true;
      try {
        // Said on every project: the dial cannot be turned there.
        for (const choice of [{}, { project: "composed" as const }]) {
          const { projectId } = await fresh(choice);
          const settings = await settingsOf(projectId);
          expect(settings["etsy.hero"]).toMatchObject({
            cutout: { state: "off", reason: null },
          });
          expect(cutouts.reads).toEqual([]);
        }
      } finally {
        cutouts.off = false;
      }
      // A project started with a photo, whose product is drawn now.
      const drawn = await fresh({ project: "composed" });
      await settingProduct(a, `CMPV-${stamp}-${sku}`, {
        source: { kind: "vector", svgUrl: "https://stub.local/piece.svg" },
      });
      const settings = await settingsOf(drawn.projectId);
      expect(settings["etsy.hero"].state).toBe("none");
      expect(cutouts.reads).toEqual([]);
    });

    it("a composed frame's price is the queue's own; a generated one keeps today's", async () => {
      // Nano Banana first, then a dearer model its provider no longer lists:
      // the queue leaves that one out, today's price does not.
      const models = [
        { provider: "google" as const, model: "gemini-nano-banana-2.1" },
        {
          provider: "openai" as const,
          model: "gpt-image-2",
          quality: "medium" as const,
        },
      ];
      const routes = proposeRoutes(await getMakerModels(a.as(a.ana)), {
        openai: true,
        google: true,
      });
      await saveMakerRoutes(a.as(a.ana), {
        ...routes,
        final: { models, fallback: true },
      });
      await recordKeyCheck({
        makerId: a.makerId,
        provider: "openai",
        error: null,
        unlisted: ["gpt-image-2"],
      });
      const { projectId } = await fresh({
        frames: { "etsy.in-use": "composed" },
      });
      const model = { ...models[0], aspect: "4:5" };
      for (const cardId of ["etsy.in-use", "etsy.lifestyle", "etsy.hero"]) {
        await db.card.update({
          where: { projectId_cardId: { projectId, cardId } },
          data: { model },
        });
      }
      const route = roleRoute(await getMakerRoutes(a.as(a.ana)), "final");
      const settings = await frameSettings(a.as(a.ana), projectId, {
        notes,
        ask: null,
        route,
      });
      const queued = await estimateSetting(a.as(a.ana), {
        projectId,
        destinationId: "etsy",
        slotKey: "in-use",
      });
      expect(settings["etsy.in-use"].price).toEqual({
        typical: fromMicros(queued.typicalMicros),
        max: fromMicros(queued.maxMicros),
      });
      const today = takeEstimate({ ...model, size: "2k" }, 0, route);
      expect(today?.max).toBeGreaterThan(fromMicros(queued.maxMicros));
      expect(settings["etsy.lifestyle"].price).toEqual(today);

      // A model that cannot run has no price on a composed frame.
      await db.card.update({
        where: { projectId_cardId: { projectId, cardId: "etsy.in-use" } },
        data: {
          model: { provider: "openai", model: "gpt-image-2", aspect: "4:5" },
        },
      });
      const unlisted = await frameSettings(a.as(a.ana), projectId, {
        notes,
        ask: null,
        route,
      });
      expect(unlisted["etsy.in-use"]).toMatchObject({
        price: null,
        make: null,
      });
    });

    // A hero set to Composed whose photo is cut out and whose setting landed
    // with its marker found, asking for its mount unless said otherwise.
    const landed = async (
      tag: string,
      over: { asks?: boolean; finishedAt?: Date } = {},
    ) => {
      const made = await fresh({ project: "composed" });
      await cutoutRow(a, {
        productId: made.product.id,
        photoUrl: made.photoUrl,
        status: "done",
        segmenter: currentSegmenterId() ?? "fake",
        maskUrl: `https://stub.local/cutouts/${tag}-${stamp}.png`,
      });
      const { jobId } = await landedSetting(made.projectId, tag, over);
      return { ...made, jobId };
    };
    const landedSetting = (
      projectId: string,
      tag: string,
      over: { asks?: boolean; finishedAt?: Date } = {},
    ) =>
      settingJob(a, {
        mode: MODE,
        projectId,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`${tag}-${stamp}`),
        marker: markerRecord("found", `${tag}-${stamp}`),
        request: {
          ...settingRequest(),
          ...((over.asks ?? true) ? { mount: true } : {}),
        },
        ...(over.finishedAt ? { finishedAt: over.finishedAt } : {}),
      });
    // The mount Kiln owes a setting, as its row reads, in this run's mode.
    const mountTask = (
      projectId: string,
      settingJobId: string,
      over: Partial<
        Parameters<typeof db.mountTask.create>[0]["data"] & {
          status: string;
        }
      > = {},
    ) =>
      db.mountTask.create({
        data: {
          makerId: a.makerId,
          projectId,
          cardId: HERO_KEY,
          settingJobId,
          mode: "live",
          ...over,
        } as Parameters<typeof db.mountTask.create>[0]["data"],
      });
    const STANDS = [
      ["waiting", { status: "queued" }, "waiting"],
      [
        "running",
        {
          status: "running",
          attempt: 1,
          leaseToken: "lease-of-the-mount",
          leaseUntil: new Date(Date.now() + 120_000),
          startedAt: new Date(),
        },
        "running",
      ],
      [
        "failed",
        {
          status: "failed",
          reason: "timeout",
          attempt: 2,
          finishedAt: new Date(),
        },
        "failed",
      ],
      [
        "skipped",
        { status: "skipped", reason: "approved", finishedAt: new Date() },
        null,
      ],
    ] as const;

    it.each(STANDS)(
      "a mount that is %s: the frame is handed how it stands, and nothing of its row, whoever reads",
      async (stand, row, making) => {
        const { projectId, jobId } = await landed(`stand-${stand}`);
        const task = await mountTask(projectId, jobId, row);
        const owner = await settingsOf(projectId);
        expect(owner[HERO_KEY]).toMatchObject({
          state: "found",
          asks: true,
          mount: { making },
        });
        const member = await settingsOf(projectId, a.bob);
        expect(member[HERO_KEY].mount).toEqual(owner[HERO_KEY].mount);
        const sent = JSON.stringify(owner);
        for (const hidden of [
          task.id,
          jobId,
          "lease-of-the-mount",
          '"timeout"',
          '"approved"',
          '"settingJobId"',
          '"attempt"',
          '"leaseToken"',
        ]) {
          expect(sent).not.toContain(hidden);
        }
        // Another frame's says nothing of this one's.
        expect(owner["etsy.in-use"].mount).toBeNull();
      },
    );

    it("a mount that was skipped reads as one never asked for", async () => {
      const none = await landed("never-asked");
      const skipped = await landed("skipped-apart");
      await mountTask(skipped.projectId, skipped.jobId, {
        status: "skipped",
        reason: "busy",
        finishedAt: new Date(),
      });
      const [before, after] = [
        (await settingsOf(none.projectId))[HERO_KEY].mount,
        (await settingsOf(skipped.projectId))[HERO_KEY].mount,
      ];
      expect(before).toMatchObject({ state: "ready", making: null });
      // Each links to its own product's page, where it links at all.
      const words = JSON.stringify(after).replaceAll(
        skipped.product.id,
        none.product.id,
      );
      expect(JSON.parse(words)).toEqual(before);
    });

    it("a row of the other mode, of an earlier setting, or of another studio is no mount on its way", async () => {
      const other = await landed("other-mode");
      await mountTask(other.projectId, other.jobId, { mode: "mock" });

      const newer = await landed("earlier", {
        finishedAt: new Date(Date.now() - 60_000),
      });
      await mountTask(newer.projectId, newer.jobId);
      await landedSetting(newer.projectId, "later");

      const b = await openStudio(`cmpv-b-${stamp}`);
      try {
        const theirs = await landed("theirs");
        await mountTask(theirs.projectId, theirs.jobId, {
          makerId: b.makerId,
        });
        for (const { projectId } of [other, newer, theirs]) {
          expect((await settingsOf(projectId))[HERO_KEY].mount).toMatchObject({
            state: "ready",
            making: null,
          });
        }
      } finally {
        await closeSettingStudio(b);
      }
    });

    it("a setting already mounted reads as mounted, whatever its row still says", async () => {
      const { mountRecord } = await import(
        "@/server/__tests__/fixtures/mount-project"
      );
      const { projectId, jobId } = await landed("by-hand");
      await mountTask(projectId, jobId);
      const take = `https://stub.local/mounts/by-hand-${stamp}.png`;
      const cutout = await db.photoCutout.findFirstOrThrow({
        where: { product: { projects: { some: { projectId } } } },
      });
      await db.productMount.create({
        data: {
          makerId: a.makerId,
          projectId,
          cardId: HERO_KEY,
          settingJobId: jobId,
          cutoutId: cutout.id,
          outputUrl: take,
          record: mountRecord(),
        },
      });
      await db.card.update({
        where: { projectId_cardId: { projectId, cardId: HERO_KEY } },
        data: { outputs: [take], status: "done" },
      });
      expect((await settingsOf(projectId))[HERO_KEY].mount).toMatchObject({
        state: "mounted",
        making: null,
      });
    });

    it("a frame turned to Generated waits for no mount", async () => {
      const { projectId, jobId } = await landed("turned");
      await mountTask(projectId, jobId);
      await saveRealism(projectId, { frames: { [HERO_KEY]: "generated" } });
      expect((await settingsOf(projectId))[HERO_KEY].mount).toMatchObject({
        making: null,
      });
    });

    it("a setting says whether it asks for its mount, from the moment it is queued", async () => {
      const { projectId } = await fresh({ project: "composed" });
      const asks = async () => (await settingsOf(projectId))[HERO_KEY].asks;
      expect(await asks()).toBe(false);
      for (const status of ["queued", "running", "done"] as const) {
        for (const mount of [true, false]) {
          await db.generationJob.deleteMany({ where: { projectId } });
          await settingJob(a, {
            mode: MODE,
            projectId,
            cardId: "setting:etsy.hero",
            status,
            request: {
              ...settingRequest(),
              ...(mount ? { mount: true } : {}),
            },
            ...(status === "done"
              ? {
                  outputUrl: SETTING_URL(`asks-${stamp}`),
                  marker: markerRecord("found", `asks-${stamp}`),
                }
              : {}),
          });
          expect(await asks(), `${status}, ${mount}`).toBe(mount);
        }
      }
    });

    it("the cut-out says whether asking for it fetches Kiln's model first", async () => {
      const { projectId } = await fresh({ project: "composed" });
      const fetches = async () =>
        (await settingsOf(projectId))[HERO_KEY].cutout?.fetchesModel;
      // The stand-in has nothing to fetch, whatever is on the disk.
      cutouts.modelPresent = false;
      try {
        expect(await fetches()).toBe(false);
        cutouts.local = true;
        expect(await fetches()).toBe(true);
        cutouts.modelPresent = true;
        expect(await fetches()).toBe(false);
        // Off, there is none to ask for.
        cutouts.modelPresent = false;
        cutouts.off = true;
        expect(await fetches()).toBe(false);
      } finally {
        cutouts.off = false;
        cutouts.local = false;
        cutouts.modelPresent = true;
      }
    });
  },
);
