import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { saveRealism } from "@/server/__tests__/fixtures/realism-project";
import {
  SETTING_URL,
  settingRequest,
} from "@/server/__tests__/fixtures/setting-project";
import type { KilnMessage } from "@/server/chat/messages";

const mode = vi.hoisted(() => ({ mock: false }));
vi.mock("next/cache", () => ({ refresh: () => {} }));
vi.mock("@/providers/mode", async (original) => ({
  ...(await original<typeof import("@/providers/mode")>()),
  providerMode: () => (mode.mock ? "mock" : "live"),
}));

// Integration test against the throwaway Postgres (see
// project-repository.db.test.ts for the setup): a change suggested for a
// scene, from the chat's card to the plan and back.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

describe.skipIf(!enabled)("a suggestion for a scene (database)", async () => {
  const maker = enabled
    ? await (await import("@/server/maker-repository")).getCurrentMaker()
    : { id: "" };
  const { db } = await import("@/lib/db");
  const repo = await import("@/server/project-repository");
  const { upsertProducts } = await import("@/server/product-repository");
  const { applySceneChangeAction } = await import("@/app/actions/board");
  const { sceneSuggestions } = await import("@/server/chat/scene-suggestions");
  const { planProject } = await import("@/domain/plan");
  const { Product } = await import("@/domain/product");
  const { CATALOG } = await import("@/lib/recipes");
  const { photoReference, startEditorState } = await import(
    "@/lib/project-start"
  );

  const sku = `SG-${Date.now()}`;
  const made: { projects: string[]; makers: string[] } = {
    projects: [],
    makers: [],
  };
  const hero = { destinationId: "etsy", slotKey: "hero" };
  const change = { knobs: { camera: "overhead" as const } };

  afterAll(async () => {
    await db.generationJob.deleteMany({
      where: { projectId: { in: made.projects } },
    });
    await db.project.deleteMany({ where: { id: { in: made.projects } } });
    await db.product.deleteMany({ where: { sku } });
    await db.maker.deleteMany({ where: { id: { in: made.makers } } });
  });

  afterEach(() => {
    mode.mock = false;
  });

  async function start() {
    const [product] = await upsertProducts(maker, [
      Product.parse({
        id: `pkg:${sku}`,
        sku,
        name: "Suggestion test plate",
        family: "Suggested",
        dimensions: { w: 9, h: 3, d: 1, unit: "in" },
        shape: "name plate",
        material: "birch plywood",
        treatment: "engraved",
        colours: [{ key: "birch", name: "Birch", face: "#E3C9A0" }],
        defaultColour: "birch",
        typography: { family: "Fraunces" },
        useContexts: ["a desk beside a laptop"],
        source: { kind: "photo", assetUrl: "https://stub.local/plate.png" },
      }),
    ]);
    const plan = planProject({
      product,
      type: "listing-kit",
      destinationIds: ["etsy"],
      catalog: CATALOG,
    });
    const id = await repo.createProject(maker, {
      type: "listing-kit",
      product,
      plan,
      editor: startEditorState({
        product,
        type: "listing-kit",
        plan,
        master: photoReference(product),
      }),
    });
    made.projects.push(id);
    return id;
  }

  const said = (project: string, after: KilnMessage[] = []): KilnMessage[] => [
    {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-suggest_tuning",
          toolCallId: "c1",
          state: "output-available",
          input: { project, frame: "etsy.hero", why: "x", ...change },
          output: {},
        } as unknown as KilnMessage["parts"][number],
      ],
    },
    ...after,
  ];
  const standing = async (project: string, who = maker) =>
    (await sceneSuggestions(who, said(project))).c1;

  it("is open, applies with a click, and then offers its take at a price", async () => {
    const id = await start();
    expect(await standing(id)).toMatchObject({
      state: "open",
      changes: [{ what: "Camera", to: "From above" }],
      offer: null,
    });
    expect(
      await applySceneChangeAction({ projectId: id, ...hero, ...change }),
    ).toBeUndefined();
    // No key in reach: the reason, and no price to click.
    const keyless = await standing(id);
    expect(keyless).toMatchObject({ state: "in-place", first: true });
    expect(keyless.offer).toMatchObject({
      next: null,
      refusal: expect.stringContaining("key"),
    });
    mode.mock = true;
    const now = await standing(id);
    expect(now).toMatchObject({ state: "in-place", first: true, notes: [] });
    expect(now.offer?.next?.max).toBeGreaterThan(0);
    // Two ideas in place for one scene ask for its take once.
    const [reply] = said(id);
    const both = await sceneSuggestions(maker, [
      {
        ...reply,
        parts: [
          ...reply.parts,
          { ...reply.parts[0], toolCallId: "c2" } as (typeof reply.parts)[0],
        ],
      },
    ]);
    expect(both.c1).toMatchObject({ state: "in-place", offer: null });
    expect(both.c2.offer?.next).toEqual(now.offer?.next);
    // A notice of Kiln's does not take the button away; the maker's next
    // message does.
    const notice = {
      id: "n1",
      role: "assistant",
      parts: [{ type: "data-kiln-event", data: { text: "Landed." } }],
    } as KilnMessage;
    const noticed = await sceneSuggestions(maker, said(id, [notice]));
    expect(noticed.c1.offer?.next).toEqual(now.offer?.next);
    const later = await sceneSuggestions(
      maker,
      said(id, [{ id: "u2", role: "user", parts: [] }]),
    );
    expect(later.c1).toMatchObject({ state: "in-place", offer: null });
  });

  it("a composed frame's idea can be applied, with no take", async () => {
    const id = await start();
    const composed =
      '"Marketplace hero" is set to Composed: make its setting on the board, or set it to Generated.';
    await saveRealism(id, { frames: { "etsy.hero": "composed" } });
    expect(await standing(id)).toMatchObject({ state: "open", offer: null });
    expect(
      await applySceneChangeAction({ projectId: id, ...hero, ...change }),
    ).toBeUndefined();
    // The dial is the reason, with no key in reach and with the mock alike.
    for (const mock of [false, true]) {
      mode.mock = mock;
      const now = await standing(id);
      expect(now).toMatchObject({ state: "in-place" });
      expect(now.offer).toMatchObject({
        next: null,
        refusal: composed,
        providers: false,
      });
    }
    // Set back to Generated, its take is offered again.
    await saveRealism(id, { frames: { "etsy.hero": null } });
    expect((await standing(id)).offer?.next?.max).toBeGreaterThan(0);
  });

  it("nothing is applied to a frame being mounted, nor while its setting is made", async () => {
    const id = await start();
    await saveRealism(id, { frames: { "etsy.hero": "composed" } });
    const batch = await db.generationBatch.create({
      data: {
        makerId: maker.id,
        projectId: id,
        mode: `suggested-${sku}`,
        count: 1,
        estimateMicros: 1,
        model: "openai gpt-image-2",
      },
    });
    const setting = await db.generationJob.create({
      data: {
        batchId: batch.id,
        makerId: maker.id,
        projectId: id,
        cardId: "setting:etsy.hero",
        mode: `suggested-${sku}`,
        status: "running",
        attempt: 1,
        maxAttempts: 2,
        request: { ...settingRequest(), mount: true },
        estimateMicros: 1,
      },
    });
    const beingMade = async () => {
      expect(await standing(id)).toMatchObject({
        state: "blocked",
        why: "In the queue: tune it when it is done.",
        offer: null,
        making: { projectId: id, version: expect.any(String) },
      });
    };
    await beingMade();
    await db.generationJob.update({
      where: { id: setting.id },
      data: {
        status: "done",
        outputUrl: SETTING_URL(sku),
        finishedAt: new Date(),
      },
    });
    const task = await db.mountTask.create({
      data: {
        makerId: maker.id,
        projectId: id,
        cardId: "etsy.hero",
        settingJobId: setting.id,
        mode: "live",
      },
    });
    for (const status of ["queued", "running"]) {
      await db.mountTask.update({ where: { id: task.id }, data: { status } });
      await beingMade();
    }
    // Over, the idea can be applied again.
    await db.mountTask.update({
      where: { id: task.id },
      data: { status: "failed", reason: "timeout" },
    });
    expect(await standing(id)).toMatchObject({ state: "open", making: null });
  });

  it("knows when the scene's last take was made with it", async () => {
    const id = await start();
    mode.mock = true;
    const { estimateProjectCards } = await import("@/server/generation-queue");
    const land = async (test = false) => {
      const { cards } = await estimateProjectCards(maker, id, ["etsy.hero"], {
        test,
      });
      await db.generationJob.create({
        data: {
          makerId: maker.id,
          projectId: id,
          cardId: "etsy.hero",
          mode: "mock",
          status: "done",
          maxAttempts: 1,
          request: cards[0].request,
          estimateMicros: 1,
          outputUrl: "https://stub.local/take.png",
          finishedAt: new Date(),
        },
      });
    };
    await land();
    await applySceneChangeAction({ projectId: id, ...hero, ...change });
    const before = await standing(id);
    expect(before).toMatchObject({ state: "in-place", taken: false });
    expect(before.offer?.next).toBeTruthy();
    // A test take shows the direction; the scene still waits for its own.
    await land(true);
    expect(await standing(id)).toMatchObject({ taken: false });
    await land();
    expect(await standing(id)).toMatchObject({
      state: "in-place",
      taken: true,
      offer: null,
    });
  });

  it("says so when the scene runs its own prompt, and offers no take of it", async () => {
    const id = await start();
    await db.card.update({
      where: { projectId_cardId: { projectId: id, cardId: "etsy.hero" } },
      data: { promptOverride: "my own words" },
    });
    await applySceneChangeAction({ projectId: id, ...hero, ...change });
    expect(await standing(id)).toMatchObject({
      state: "in-place",
      notes: [expect.stringContaining("its own prompt")],
      reads: false,
      offer: null,
    });
  });

  it("refuses what is not a change, and what the scene does not offer", async () => {
    const id = await start();
    const apply = (over: object) =>
      applySceneChangeAction({ projectId: id, ...hero, ...over });
    expect(await apply({})).toEqual({ error: expect.any(String) });
    expect(await apply({ knobs: { camera: "sideways" } })).toEqual({
      error: "Kiln cannot read that change.",
    });
    expect(await apply({ place: "a\u0000b" })).toEqual({
      error: "Kiln cannot read that change.",
    });
    expect(await apply({ colour: "plaid" })).toEqual({
      error: expect.stringContaining("plaid"),
    });
  });

  it("is gone for another studio, which cannot apply it either", async () => {
    const id = await start();
    const other = await db.maker.create({
      data: { name: `Other ${sku}`, slug: `other-${sku.toLowerCase()}` },
    });
    made.makers.push(other.id);
    expect(await standing(id, other)).toMatchObject({
      state: "gone",
      changes: [],
      offer: null,
    });
    const { changeScene } = await import("@/server/scene-change");
    await expect(changeScene(other, id, hero, change)).rejects.toThrow(
      "project not found",
    );
    expect(await standing(id)).toMatchObject({ state: "open" });
  });
});
