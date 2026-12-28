import { describe, expect, it } from "vitest";
import {
  frameSlots,
  frameViews,
  waitingComposed,
  waitingFrames,
} from "@/domain/frame-view";
import {
  approveSlot,
  type JobLike,
  ProjectPlan,
  planProject,
  withSlotLook,
} from "@/domain/plan";
import { SEED_DESTINATIONS, SEED_SHOT_LISTS } from "@/domain/seed";
import { CUTTING_BOARD } from "./fixtures/cutting-board";
import { DOOR_TAG } from "./fixtures/door-tag";

const launch = () =>
  planProject({
    product: CUTTING_BOARD,
    type: "launch",
    destinationIds: ["etsy", "instagram"],
    catalog: { destinations: SEED_DESTINATIONS, shotLists: SEED_SHOT_LISTS },
  });
const take = (url: string) => ({ status: "done" as const, outputs: [url] });

describe("frameViews", () => {
  it("names each scene's look for a product in more than one, and none for one in a single look", () => {
    const plan = withSlotLook(
      planProject({
        product: DOOR_TAG,
        type: "listing-kit",
        destinationIds: ["etsy"],
        catalog: {
          destinations: SEED_DESTINATIONS,
          shotLists: SEED_SHOT_LISTS,
        },
      }),
      { destinationId: "etsy", slotKey: "hero" },
      { colour: "gold-black", style: "do-not-disturb" },
    );
    const frames = frameViews(plan, {}, {}, DOOR_TAG);
    const at = (frame: string) => frames.find((f) => f.frame === frame);
    expect(at("etsy.hero")?.look).toEqual({
      colour: "gold-black",
      style: "do-not-disturb",
      name: "Gold/Black · Do not disturb",
    });
    expect(at("etsy.in-use")?.look).toEqual({
      colour: "black-white",
      name: "Black/White · Quiet please",
    });
    expect(at("etsy.size")).not.toHaveProperty("look");
    expect(frameViews(plan, {}, {})[0]).not.toHaveProperty("look");
  });

  it("passes on what in the product's text contradicts a scene's colour", () => {
    const named = { ...DOOR_TAG, name: "Engraved door tag, black & white" };
    const plan = withSlotLook(
      planProject({
        product: named,
        type: "listing-kit",
        destinationIds: ["etsy"],
        catalog: {
          destinations: SEED_DESTINATIONS,
          shotLists: SEED_SHOT_LISTS,
        },
      }),
      { destinationId: "etsy", slotKey: "hero" },
      { colour: "gold-black" },
    );
    const frames = frameViews(plan, {}, {}, named);
    const at = (frame: string) => frames.find((f) => f.frame === frame);
    expect(at("etsy.hero")?.look?.textWarning).toContain("its name says white");
    expect(at("etsy.in-use")?.look).not.toHaveProperty("textWarning");
  });

  it("passes on Kiln's check of a scene's shown take, and null for one never checked", () => {
    const check = {
      status: "failed" as const,
      engine: "apple-vision",
      lines: [{ expected: "205", found: false }],
      problems: ['missing "205"'],
      notes: [],
      scale: "10 x 6 in, about 1/3 as wide as the door",
      checkedAt: "2026-11-02T10:00:00.000Z",
    };
    const frames = frameViews(
      launch(),
      {
        "etsy.hero": take("https://x/hero.png"),
        "etsy.in-use": take("https://x/in-use.png"),
      },
      {},
      CUTTING_BOARD,
      { "etsy.hero": check, "etsy.in-use": null, "etsy.size": check },
    );
    const at = (frame: string) => frames.find((f) => f.frame === frame);
    expect(at("etsy.hero")?.check).toEqual({
      status: "failed",
      problems: ['missing "205"'],
      notes: [],
      scale: "10 x 6 in, about 1/3 as wide as the door",
    });
    expect(at("etsy.in-use")?.check).toBeNull();
    // Only a scene with a take shown carries one.
    expect(at("etsy.size")).not.toHaveProperty("check");
    expect(at("etsy.detail")).not.toHaveProperty("check");
  });

  it("names each frame, its state and the take an approval would approve", () => {
    const plan = approveSlot(
      launch(),
      { destinationId: "etsy", slotKey: "in-use" },
      take("https://x/in-use.png"),
    );
    const frames = frameViews(
      plan,
      {
        "etsy.hero": take("https://x/hero-2.png"),
        "etsy.in-use": take("https://x/in-use.png"),
        // A re-roll on its way: its last take is not what approval reads.
        "etsy.detail": { status: "rendering", outputs: ["https://x/d.png"] },
      },
      { "etsy.lifestyle": { status: "queued", attempt: 0 } },
    );
    const at = (frame: string) => frames.find((f) => f.frame === frame);
    expect(at("etsy.hero")).toMatchObject({
      destinationId: "etsy",
      slotKey: "hero",
      fill: "scene",
      state: "to-review",
      output: "https://x/hero-2.png",
      approvedOutput: null,
      approvable: true,
    });
    expect(at("etsy.in-use")).toMatchObject({
      state: "approved",
      output: "https://x/in-use.png",
      approvedOutput: "https://x/in-use.png",
      approvable: false,
    });
    expect(at("etsy.detail")).toMatchObject({
      state: "generating",
      output: null,
      approvable: false,
    });
    expect(at("etsy.lifestyle")).toMatchObject({
      state: "queued",
      approvable: false,
    });
    // An exact frame is drawn at export: nothing to read or approve here.
    const exact = frames.find((f) => f.fill === "exact");
    expect(exact).toMatchObject({ state: "exact", output: null });
    // Instagram's "in place" repeats Etsy's approved scene.
    expect(at("instagram.in-place")).toMatchObject({
      fill: "shared",
      versionOf: "etsy.in-use",
      state: "approved",
      output: "https://x/in-use.png",
      approvable: false,
    });
  });

  it("lists every slot of every destination in the plan's order", () => {
    const plan = launch();
    const frames = frameViews(plan, {}, {});
    expect(frames.map((f) => f.frame)).toEqual(
      plan.destinations.flatMap((d) =>
        d.slots.map((s) => `${d.destinationId}.${s.key}`),
      ),
    );
  });

  it("names the model a take ran on after a move down its route", () => {
    const ranOn = {
      label: "Gemini 3.1 Flash Image",
      from: "GPT Image 2",
      reason: "OpenAI answered 503",
    };
    const frames = frameViews(
      launch(),
      { "etsy.hero": take("https://x/hero.png") },
      { "etsy.hero": { status: "done", attempt: 1, ranOn } },
    );
    expect(frames.find((f) => f.frame === "etsy.hero")?.ranOn).toEqual(ranOn);
    expect(frames.find((f) => f.frame === "etsy.size")).not.toHaveProperty(
      "ranOn",
    );
  });
});

describe("waitingFrames", () => {
  it("is the scenes with a card and no take, nothing queued for them", () => {
    const plan = launch();
    const scenes = plan.destinations.flatMap((d) =>
      d.slots
        .filter((s) => s.fill === "scene" && !s.versionOf)
        .map((s) => `${d.destinationId}.${s.key}`),
    );
    const draft = { status: "draft" as const, outputs: [] };
    const cards = Object.fromEntries(scenes.map((id) => [id, draft]));
    const [first, second, third] = scenes;
    const waiting = waitingFrames(
      frameSlots(
        plan,
        {
          ...cards,
          [first]: take("https://x/a.png"),
          [third]: { status: "error" as const, outputs: [] },
        },
        { [second]: { status: "queued", attempt: 0 } },
      ),
    );
    // A take waits for a decision, not a batch; a failed one counts.
    expect(waiting).not.toContain(first);
    expect(waiting).not.toContain(second);
    expect(waiting).toContain(third);
    expect(waiting.every((id) => scenes.includes(id))).toBe(true);
    // No card yet (not drafted): nothing to generate from.
    expect(waitingFrames(frameSlots(plan, {}, {}))).toEqual([]);
  });
});

describe("a test take", () => {
  it("shows to review, marked as a test, and is never approvable", () => {
    const frames = frameViews(
      launch(),
      { "etsy.hero": take("https://x/hero-test.png") },
      { "etsy.hero": { status: "done", attempt: 1, test: true } },
    );
    expect(frames.find((f) => f.frame === "etsy.hero")).toMatchObject({
      state: "to-review",
      test: true,
      approvable: false,
    });
  });
});

describe("a composed frame", () => {
  // Every frame set in a place is composed, but the one that says otherwise.
  const composedLaunch = () => {
    const plan = launch();
    return ProjectPlan.parse({
      ...plan,
      realism: "composed",
      destinations: plan.destinations.map((d) => ({
        ...d,
        slots: d.slots.map((s) =>
          s.key === "in-use" ? { ...s, realism: "generated" } : s,
        ),
      })),
    });
  };
  const draft = { status: "draft" as const, outputs: [] };
  const drafts = (plan: ProjectPlan) =>
    Object.fromEntries(
      plan.destinations.flatMap((d) =>
        d.slots
          .filter((s) => s.fill === "scene")
          .map((s) => [`${d.destinationId}.${s.key}`, draft]),
      ),
    );

  it("a composed frame does not wait for the batch", () => {
    const plan = composedLaunch();
    const slots = frameSlots(plan, drafts(plan), {});
    const waiting = waitingFrames(slots);
    for (const id of ["etsy.hero", "etsy.lifestyle", "instagram.hook"]) {
      expect(waiting).not.toContain(id);
    }
    // The ones the model draws wait as before.
    for (const id of ["etsy.in-use", "etsy.detail", "etsy.gift"]) {
      expect(waiting).toContain(id);
    }
  });

  it("composed frames waiting for a first take are listed apart", () => {
    const plan = composedLaunch();
    const cards = drafts(plan);
    expect(waitingComposed(frameSlots(plan, cards, {}))).toEqual([
      "etsy.hero",
      "etsy.lifestyle",
      "instagram.hook",
    ]);
    // Not one with a take to look at, one in the queue, or one with no card.
    const { "instagram.hook": _none, ...rest } = cards;
    expect(
      waitingComposed(
        frameSlots(
          plan,
          { ...rest, "etsy.hero": take("https://x/hero.png") },
          { "etsy.lifestyle": { status: "queued", attempt: 0 } },
        ),
      ),
    ).toEqual([]);
    // With no choice anywhere none is.
    expect(waitingComposed(frameSlots(launch(), cards, {}))).toEqual([]);
  });

  it("a frame with no dial carries no realism", () => {
    const plan = composedLaunch();
    const frames = frameViews(plan, {}, {});
    const at = (id: string) => frames.find((f) => f.frame === id);
    expect(at("etsy.hero")).toMatchObject({ realism: "composed" });
    expect(at("etsy.in-use")).toMatchObject({ realism: "generated" });
    expect(at("etsy.detail")).toMatchObject({ realism: "generated" });
    for (const id of ["etsy.size", "etsy.video", "instagram.story"]) {
      expect(at(id)).toBeDefined();
      expect(at(id)).not.toHaveProperty("realism");
    }
    // A frame that has one says so on a plan where nothing was chosen.
    expect(
      frameViews(launch(), {}, {}).find((f) => f.frame === "etsy.hero"),
    ).toMatchObject({ realism: "generated" });
  });
});

describe("a composed frame being made", () => {
  // Two frames are composed, the rest are not.
  const plan = (() => {
    const made = launch();
    return ProjectPlan.parse({
      ...made,
      destinations: made.destinations.map((d) => ({
        ...d,
        slots: d.slots.map((s) =>
          ["etsy.hero", "instagram.hook"].includes(
            `${d.destinationId}.${s.key}`,
          )
            ? { ...s, realism: "composed" }
            : s,
        ),
      })),
    });
  })();
  const HERO = "etsy.hero";
  const SETTING = "setting:etsy.hero";
  const HERO_REF = { destinationId: "etsy", slotKey: "hero" };
  const job = (status: JobLike["status"], attempt = 1): JobLike => ({
    status,
    attempt,
  });
  type Mounts = Record<string, "waiting" | "running" | "failed">;
  type Cards = Parameters<typeof frameSlots>[1];
  // The frame as the board has it, and as an agent reads it.
  const read = (
    jobs: Record<string, JobLike>,
    mounts: Mounts = {},
    cards: Cards = {},
    on = plan,
    id = HERO,
  ) => {
    const slot = frameSlots(on, cards, jobs, mounts).find(
      (s) => s.cardId === id,
    );
    const frame = frameViews(on, cards, jobs, undefined, {}, mounts).find(
      (f) => f.frame === id,
    );
    if (!slot || !frame) throw new Error(`no ${id}`);
    return { view: slot.view, frame };
  };

  it.each([
    ["its setting queued", job("queued", 0), {}, "queued", "waiting"],
    ["its setting running", job("running"), {}, "generating", "running"],
    [
      "its setting's second try waiting",
      job("queued", 1),
      {},
      "retrying",
      "waiting",
    ],
    [
      "its setting's second try running",
      job("running", 2),
      {},
      "retrying",
      "running",
    ],
    [
      "its mount waiting",
      job("done"),
      { [HERO]: "waiting" },
      "queued",
      "waiting",
    ],
    [
      "its mount running",
      job("done"),
      { [HERO]: "running" },
      "mounting",
      "running",
    ],
    // Another scene was bought before the first was mounted.
    [
      "its setting running, an earlier one's mount waiting",
      job("running"),
      { [HERO]: "waiting" },
      "generating",
      "running",
    ],
  ] as [string, JobLike, Mounts, string, string][])(
    "%s, it reads as being made, with a first take still to come or one to replace",
    (_what, setting, mounts, state, composing) => {
      const jobs = { [SETTING]: setting };
      for (const cards of [
        {},
        { [HERO]: { status: "draft" as const, outputs: [] } },
        { [HERO]: take("https://x/hero.png") },
        // Its last take failed: it is being made now.
        { [HERO]: { status: "error" as const, outputs: [] } },
      ] as Cards[]) {
        const { view, frame } = read(jobs, mounts, cards);
        expect(view).toEqual({
          state,
          failed: false,
          inBatch: true,
          composing,
        });
        expect(frame).toMatchObject({
          state,
          failed: false,
          inBatch: true,
          approvable: false,
        });
      }
    },
  );

  it("with its setting or its mount over it reads as it did, and nobody waits for it", () => {
    for (const [jobs, mounts] of [
      [{}, {}],
      [{ [SETTING]: job("failed", 2) }, {}],
      [{ [SETTING]: job("canceled", 0) }, {}],
      [{ [SETTING]: job("done") }, {}],
      [{ [SETTING]: job("done") }, { [HERO]: "failed" }],
    ] as [Record<string, JobLike>, Mounts][]) {
      const waiting = read(jobs, mounts, {
        [HERO]: { status: "draft", outputs: [] },
      });
      expect(waiting.view).toEqual({ state: "queued", failed: false });
      expect(waiting.frame.inBatch).not.toBe(true);
      const made = read(jobs, mounts, { [HERO]: take("https://x/hero.png") });
      expect(made.view).toEqual({ state: "to-review", failed: false });
      expect(made.frame).toMatchObject({ approvable: true });
      expect(made.frame.inBatch).not.toBe(true);
    }
  });

  it("an approved frame says approved and a delivered one delivered while another scene is made", () => {
    const cards = { [HERO]: take("https://x/hero.png") };
    const approved = approveSlot(plan, HERO_REF, cards[HERO]);
    const delivered = ProjectPlan.parse({
      ...approved,
      destinations: approved.destinations.map((d) => ({
        ...d,
        slots: d.slots.map((s) =>
          s.approvedOutput ? { ...s, deliveredAt: "2026-12-20T10:00:00Z" } : s,
        ),
      })),
    });
    for (const [on, state] of [
      [approved, "approved"],
      [delivered, "delivered"],
    ] as const) {
      for (const [setting, mounts] of [
        [job("running"), {}],
        [job("done"), { [HERO]: "waiting" }],
        [job("done"), { [HERO]: "running" }],
      ] as [JobLike, Mounts][]) {
        const { view, frame } = read({ [SETTING]: setting }, mounts, cards, on);
        expect(view).toEqual({ state, failed: false });
        expect(frame.state).toBe(state);
        expect(frame.inBatch).not.toBe(true);
      }
    }
  });

  it("a frame switched off is off, and one the model draws says nothing of its setting", () => {
    const off = ProjectPlan.parse({
      ...plan,
      destinations: plan.destinations.map((d) => ({
        ...d,
        slots: d.slots.map((s) => ({ ...s, off: true })),
      })),
    });
    const running = job("running");
    expect(read({ [SETTING]: running }, {}, {}, off).view).toEqual({
      state: "off",
      failed: false,
    });
    expect(
      read({ "setting:etsy.in-use": running }, {}, {}, plan, "etsy.in-use")
        .view,
    ).toEqual({ state: "queued", failed: false });
  });

  it("the frame's own take in the queue is what it says", () => {
    const own = read(
      { [HERO]: job("running", 2), [SETTING]: job("queued", 0) },
      { [HERO]: "running" },
    );
    expect(own.view).toEqual({
      state: "retrying",
      failed: false,
      inBatch: true,
    });
    // One the model draws says it is being made too.
    const drawn = read(
      { "etsy.in-use": job("queued", 0) },
      {},
      {},
      plan,
      "etsy.in-use",
    );
    expect(drawn.frame).toMatchObject({ state: "queued", inBatch: true });
  });

  it("it changes no other frame, a version of it either, and leaves the ones that wait", () => {
    const cards = Object.fromEntries(
      plan.destinations.flatMap((d) =>
        d.slots.map((s) => [
          `${d.destinationId}.${s.key}`,
          { status: "draft" as const, outputs: [] },
        ]),
      ),
    );
    const HOOK = "instagram.hook";
    const before = frameSlots(plan, cards, {});
    const during = frameSlots(
      plan,
      cards,
      { "setting:instagram.hook": job("done") },
      { [HOOK]: "running" },
    );
    const others = (slots: typeof before) =>
      slots.filter((s) => s.cardId !== HOOK);
    expect(others(during)).toEqual(others(before));
    expect(others(during).some((s) => s.slot.versionOf === HOOK)).toBe(true);
    expect(waitingComposed(before)).toEqual([HERO, HOOK]);
    expect(waitingComposed(during)).toEqual([HERO]);
    expect(waitingFrames(during)).toEqual(waitingFrames(before));
  });
});
