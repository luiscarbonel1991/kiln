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
  savedPlan,
  savedSlot,
  saveRealism,
  withRealism,
} from "@/server/__tests__/fixtures/realism-project";
import {
  closeSettingStudio,
  plannedProject,
  productlessProject,
  settingJob,
  settingProduct,
} from "@/server/__tests__/fixtures/setting-project";
import type { Person, Studio } from "@/server/__tests__/fixtures/studio-keys";
import type { MakerRef } from "@/server/maker-repository";

// Turning a frame between Composed and Generated, against the throwaway
// Postgres (see project-repository.db.test.ts): it changes the plan and
// nothing else. Studios of its own; jobs in a mode no worker claims.
const cutouts = vi.hoisted(() => ({ off: false }));
vi.mock("@/server/cutout/mode", async (original) => {
  const real = await original<typeof import("@/server/cutout/mode")>();
  return {
    ...real,
    cutoutMode: () => (cutouts.off ? "off" : real.cutoutMode()),
    currentSegmenterId: () => (cutouts.off ? null : real.currentSegmenterId()),
  };
});

const MODE = "realism-dial-test";
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

const PLACE =
  "Composed is only for frames that show your product in a place; the model draws this one.";
const PHOTO = "Composed needs a product made from a photo; this one has none.";
const CUTOUTS =
  "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.";
const OFF = "Switch this frame on first.";

describe.skipIf(!enabled)("turning a frame's realism (database)", async () => {
  const { db } = await import("@/lib/db");
  const projects = await import("@/server/project-repository");
  const { budget } = await import("@/server/generation-repository");
  const { openStudio } = await import(
    "@/server/__tests__/fixtures/studio-keys"
  );
  // The module under test, read by each test: a missing one fails them all by
  // its name, not the file.
  const setFrameRealism = async (
    maker: MakerRef,
    input: {
      projectId: string;
      destinationId: string;
      slotKey: string;
      realism: "composed" | "generated";
      everywhere: boolean;
    },
  ): Promise<unknown> =>
    (await import("@/server/frame-realism")).setFrameRealism(maker, input);

  let a: Studio;
  let b: Studio;
  const stamp = Date.now();
  beforeAll(async () => {
    a = await openStudio(`dial-a-${stamp}`);
    b = await openStudio(`dial-b-${stamp}`);
  });
  afterAll(async () => {
    await closeSettingStudio(a);
    await closeSettingStudio(b);
  });
  beforeEach(() => {
    cutouts.off = false;
  });

  let count = 0;
  const VECTOR = {
    source: { kind: "vector", svgUrl: "https://stub.local/piece.svg" },
  };
  const fresh = async (choice?: Parameters<typeof saveRealism>[1]) => {
    const sku = `DIAL-${stamp}-${++count}`;
    const product = await settingProduct(a, sku);
    const projectId = await plannedProject(a, product);
    if (choice) await saveRealism(projectId, choice);
    return {
      projectId,
      product,
      // The product stops being made from a photo.
      drawn: () => settingProduct(a, sku, VECTOR),
    };
  };
  const at = (projectId: string, frame: string) => {
    const [destinationId, slotKey] = frame.split(".");
    return { projectId, destinationId, slotKey };
  };
  const turn = (
    projectId: string,
    frame: string,
    realism: "composed" | "generated",
    more: { everywhere?: boolean; as?: Person } = {},
  ) =>
    setFrameRealism(a.as(more.as ?? a.ana), {
      ...at(projectId, frame),
      realism,
      everywhere: more.everywhere ?? false,
    });
  const plan = (projectId: string) => savedPlan(projectId);
  // Everything of a project but its plan and the time it last changed.
  const rest = async (projectId: string) => {
    const row = await db.project.findUniqueOrThrow({
      where: { id: projectId },
      include: { cards: { orderBy: { cardId: "asc" } } },
    });
    const { plan: _plan, updatedAt: _at, ...kept } = row;
    return {
      kept,
      jobs: await db.generationJob.findMany({
        where: { projectId },
        orderBy: { id: "asc" },
      }),
      batches: await db.generationBatch.findMany({
        where: { projectId },
        orderBy: { id: "asc" },
      }),
      spend: await budget(a.makerId),
    };
  };
  const land = (projectId: string, frame: string, url: string) =>
    db.card.update({
      where: { projectId_cardId: { projectId, cardId: frame } },
      data: { outputs: [url], status: "done" },
    });

  it("turning the dial changes only the plan", async () => {
    const { projectId } = await fresh();
    const hero = { destinationId: "etsy", slotKey: "hero" };
    // A frame in each state it can be turned in: waiting, in the queue, to
    // review, approved, delivered.
    await settingJob(a, {
      mode: MODE,
      projectId,
      cardId: "instagram.hook",
      status: "queued",
    });
    await land(projectId, "etsy.lifestyle", "https://stub.local/l.png");
    await land(projectId, "etsy.hero", "https://stub.local/h.png");
    await projects.setSlotApproval(a.as(a.ana), projectId, hero, true);
    const approved = await plan(projectId);
    await db.project.update({
      where: { id: projectId },
      data: {
        plan: JSON.parse(
          JSON.stringify({
            ...approved,
            destinations: approved.destinations.map((d) => ({
              ...d,
              slots: d.slots.map((s) =>
                d.destinationId === "etsy" && s.key === "hero"
                  ? { ...s, deliveredAt: "2026-12-20T10:00:00.000Z" }
                  : s,
              ),
            })),
          }),
        ),
      },
    });
    const planned = await plan(projectId);
    const others = await rest(projectId);
    const frames: Record<string, "composed"> = {};
    for (const frame of [
      "etsy.in-use",
      "instagram.hook",
      "etsy.lifestyle",
      "etsy.hero",
    ]) {
      await turn(projectId, frame, "composed");
      frames[frame] = "composed";
      expect(await plan(projectId), frame).toEqual(
        withRealism(planned, { frames }),
      );
      expect(await rest(projectId), frame).toEqual(others);
    }
    expect(await savedSlot(projectId, "etsy.hero")).toMatchObject({
      approvedOutput: "https://stub.local/h.png",
      deliveredAt: "2026-12-20T10:00:00.000Z",
      realism: "composed",
    });
    // Back to what the project uses, nothing of it is left.
    for (const frame of Object.keys(frames)) {
      await turn(projectId, frame, "generated");
    }
    expect(await plan(projectId)).toEqual(planned);
    expect(await rest(projectId)).toEqual(others);
  });

  it("use on every frame sets the project's default and keeps the others' own choices", async () => {
    const { projectId } = await fresh({
      frames: { "etsy.hero": "composed", "etsy.lifestyle": "composed" },
    });
    const before = await rest(projectId);
    const planned = await plan(projectId);
    await turn(projectId, "etsy.hero", "composed", { everywhere: true });
    expect(await plan(projectId)).toEqual(
      withRealism(planned, {
        project: "composed",
        frames: { "etsy.hero": null },
      }),
    );
    // Turned back from another frame, the one with its own choice keeps it.
    await turn(projectId, "etsy.in-use", "generated");
    await turn(projectId, "etsy.in-use", "generated", { everywhere: true });
    expect(await savedSlot(projectId, "etsy.in-use")).not.toHaveProperty(
      "realism",
    );
    expect(await savedSlot(projectId, "etsy.lifestyle")).toMatchObject({
      realism: "composed",
    });
    expect((await plan(projectId)).realism ?? "generated").toBe("generated");
    expect(await rest(projectId)).toEqual(before);
  });

  it("each refusal, in order", async () => {
    const { projectId, drawn } = await fresh();
    const untouched = await plan(projectId);
    const refuses = async (
      frame: string,
      words: string,
      everywhere = false,
    ) => {
      await expect(
        turn(projectId, frame, "composed", { everywhere }),
      ).rejects.toThrow(words);
      expect(await plan(projectId)).toEqual(untouched);
    };
    // A frame not set in a place, on a product and a Kiln that could.
    await refuses("etsy.detail", PLACE);
    await refuses("etsy.gift", PLACE);
    // Cut-outs off alone.
    cutouts.off = true;
    await refuses("etsy.hero", CUTOUTS);
    await refuses("etsy.hero", CUTOUTS, true);
    // All three at once: the place first, then the product.
    await drawn();
    await refuses("etsy.detail", PLACE);
    await refuses("etsy.hero", PHOTO);
    cutouts.off = false;
    await refuses("etsy.hero", PHOTO);
    await refuses("etsy.hero", PHOTO, true);
    // A project with no product at all has no photo either.
    const bare = await productlessProject(
      a,
      await settingProduct(a, `DIAL-${stamp}-${++count}`),
    );
    await expect(turn(bare, "etsy.hero", "composed")).rejects.toThrow(PHOTO);
  });

  it("a frame can always go back to generated", async () => {
    const { projectId, drawn } = await fresh({
      project: "composed",
      frames: { "etsy.in-use": "generated" },
    });
    await drawn();
    cutouts.off = true;
    await turn(projectId, "etsy.hero", "generated");
    expect(await savedSlot(projectId, "etsy.hero")).toMatchObject({
      realism: "generated",
    });
    await turn(projectId, "etsy.hero", "generated", { everywhere: true });
    expect((await plan(projectId)).realism ?? "generated").toBe("generated");
  });

  it("a frame switched off, with no dial, or not in the plan is refused", async () => {
    const { projectId } = await fresh();
    await projects.setSlotOff(
      a.as(a.ana),
      projectId,
      { destinationId: "etsy", slotKey: "hero" },
      true,
    );
    const untouched = await plan(projectId);
    for (const realism of ["composed", "generated"] as const) {
      for (const everywhere of [false, true]) {
        await expect(
          turn(projectId, "etsy.hero", realism, { everywhere }),
        ).rejects.toThrow(OFF);
        for (const frame of [
          "etsy.size",
          "etsy.video",
          "instagram.story",
          "instagram.in-place",
          "etsy.nope",
          "nowhere.hero",
        ]) {
          await expect(
            turn(projectId, frame, realism, { everywhere }),
            frame,
          ).rejects.toThrow();
        }
      }
    }
    expect(await plan(projectId)).toEqual(untouched);
    // The frame beside it can be turned.
    await turn(projectId, "etsy.in-use", "composed");
    expect(await savedSlot(projectId, "etsy.in-use")).toMatchObject({
      realism: "composed",
    });
  });

  it("two frames turned at once both persist", async () => {
    for (let round = 0; round < 5; round++) {
      const { projectId } = await fresh();
      await Promise.all(
        ["etsy.hero", "etsy.in-use", "etsy.lifestyle"].map((frame) =>
          turn(projectId, frame, "composed"),
        ),
      );
      for (const frame of ["etsy.hero", "etsy.in-use", "etsy.lifestyle"]) {
        expect(await savedSlot(projectId, frame), frame).toMatchObject({
          realism: "composed",
        });
      }
    }
  });

  it("a dial and an approval at once both persist", async () => {
    for (let round = 0; round < 5; round++) {
      const { projectId } = await fresh();
      await land(projectId, "etsy.hero", "https://stub.local/h.png");
      await Promise.all([
        turn(projectId, "etsy.hero", "composed"),
        projects.setSlotApproval(
          a.as(a.bob),
          projectId,
          { destinationId: "etsy", slotKey: "hero" },
          true,
        ),
      ]);
      expect(await savedSlot(projectId, "etsy.hero")).toMatchObject({
        realism: "composed",
        approvedOutput: "https://stub.local/h.png",
      });
    }
  });

  it("an owner and a member may both turn it", async () => {
    const { projectId } = await fresh();
    await turn(projectId, "etsy.hero", "composed", { as: a.ana });
    await turn(projectId, "etsy.in-use", "composed", { as: a.bob });
    await turn(projectId, "etsy.in-use", "composed", {
      as: a.bob,
      everywhere: true,
    });
    expect(await plan(projectId)).toMatchObject({ realism: "composed" });
    expect(await savedSlot(projectId, "etsy.hero")).toMatchObject({
      realism: "composed",
    });
  });

  it("another studio's project is not found and unchanged", async () => {
    const { projectId } = await fresh();
    const untouched = await plan(projectId);
    for (const everywhere of [false, true]) {
      for (const realism of ["composed", "generated"] as const) {
        await expect(
          setFrameRealism(b.as(b.ana), {
            ...at(projectId, "etsy.hero"),
            realism,
            everywhere,
          }),
        ).rejects.toThrow("project not found");
      }
    }
    // Its own frame's reasons are not told to it either.
    await expect(
      setFrameRealism(b.as(b.ana), {
        ...at(projectId, "etsy.detail"),
        realism: "composed",
        everywhere: false,
      }),
    ).rejects.toThrow("project not found");
    expect(await plan(projectId)).toEqual(untouched);
  });
});
