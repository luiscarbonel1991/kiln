import { describe, expect, it } from "vitest";
import { DOOR_TAG } from "@/domain/__tests__/fixtures/door-tag";
import {
  type ProjectPlan,
  planProject,
  type SlotView,
  withSlotTuning,
} from "@/domain/plan";
import { Product } from "@/domain/product";
import { CATALOG } from "@/lib/recipes";
import {
  heldBack,
  previewChange,
  SceneChange,
  suggestedState,
  withSceneChange,
} from "@/lib/scene-change";

// A change an agent suggests for a scene, worked out against its plan: what it
// would move, whether it is already so, and why it cannot be made now.

const product = Product.parse({
  id: "prod-s",
  sku: "SC-01",
  name: "Hallway piece",
  family: "Home",
  dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
  shape: "rounded rectangle",
  material: "birch plywood",
  treatment: "engraved",
  colours: [{ key: "birch", name: "Birch", face: "#E3C9A0" }],
  defaultColour: "birch",
  typography: { family: "Fraunces" },
  useContexts: ["a hallway shelf"],
  source: { kind: "photo", assetUrl: "https://storage.test/piece.png" },
});
const planOf = (p: Product) =>
  planProject({
    product: p,
    type: "listing-kit",
    destinationIds: ["etsy"],
    catalog: CATALOG,
  });
const plan = planOf(product);
const hero = { destinationId: "etsy", slotKey: "hero" };
const slotOf = (p: ProjectPlan) => {
  const slot = p.destinations[0].slots.find((s) => s.key === "hero");
  if (!slot) throw new Error("no hero");
  return slot;
};
const change = (input: object) => SceneChange.parse(input);
const TO_REVIEW: SlotView = { state: "to-review", failed: false };
const state = (over: Partial<Parameters<typeof suggestedState>[0]> = {}) =>
  suggestedState({
    plan,
    ref: hero,
    change: change({ knobs: { camera: "above" } }),
    product,
    view: TO_REVIEW,
    ...over,
  });

describe("what a change would move", () => {
  it("names each choice, from what to what, in the board's words", () => {
    expect(
      previewChange({
        plan,
        ref: hero,
        change: change({ knobs: { camera: "above" } }),
        product,
      }),
    ).toEqual([
      { what: "Camera", from: expect.any(String), to: "A little above" },
    ]);
  });

  it("shows what comes with a place: a hero leaves its plain backdrop", () => {
    const sweep = withSlotTuning(plan, hero, {
      knob: "setting",
      stop: "sweep",
    });
    const lines = previewChange({
      plan: sweep,
      ref: hero,
      change: change({ place: "on a walnut desk" }),
      product,
    });
    expect(lines).toEqual([
      { what: "Setting", from: "Plain backdrop", to: "In its place" },
      {
        what: "Place",
        from: "the product's places, in order",
        to: "on a walnut desk",
      },
    ]);
  });

  it("names a colour and a style, and refuses one the product does not have", () => {
    const [colour] = DOOR_TAG.colours.filter(
      (c) => c.inStock && c.key !== DOOR_TAG.defaultColour,
    );
    const tag = planOf(DOOR_TAG);
    expect(
      previewChange({
        plan: tag,
        ref: hero,
        change: change({ colour: colour.key }),
        product: DOOR_TAG,
      }),
    ).toEqual([{ what: "Colour", from: expect.any(String), to: colour.name }]);
    expect(() =>
      previewChange({
        plan: tag,
        ref: hero,
        change: change({ colour: "plaid" }),
        product: DOOR_TAG,
      }),
    ).toThrow(/no colour "plaid"/);
  });

  it("is empty when the scene is already so", () => {
    const tuned = withSceneChange(
      plan,
      hero,
      change({ knobs: { camera: "above" } }),
    );
    expect(slotOf(tuned).tuned).toEqual({ camera: "above" });
    expect(
      previewChange({
        plan: tuned,
        ref: hero,
        change: change({ knobs: { camera: "above" } }),
        product,
      }),
    ).toEqual([]);
  });
});

describe("where a suggestion stands", () => {
  it("is open until the scene is so, then in place, and open again if moved", () => {
    expect(state()).toMatchObject({ state: "open", why: null });
    const tuned = withSlotTuning(plan, hero, { knob: "camera", stop: "above" });
    expect(state({ plan: tuned })).toMatchObject({
      state: "in-place",
      changes: [],
    });
    const moved = withSlotTuning(tuned, hero, { knob: "camera", stop: "eye" });
    expect(state({ plan: moved })).toMatchObject({
      state: "open",
      changes: [{ what: "Camera", from: "Eye level", to: "A little above" }],
    });
  });

  it("is blocked in the board's words while the scene is approved or in the queue", () => {
    expect(state({ view: { state: "approved", failed: false } })).toMatchObject(
      { state: "blocked", why: expect.stringMatching(/undo/i) },
    );
    expect(
      state({ view: { state: "queued", failed: false, inBatch: true } }),
    ).toMatchObject({ state: "blocked", why: expect.stringMatching(/queue/i) });
  });

  it("is in place, never blocked, once applied and queued", () => {
    const tuned = withSlotTuning(plan, hero, { knob: "camera", stop: "above" });
    expect(
      state({
        plan: tuned,
        view: { state: "generating", failed: false, inBatch: true },
      }),
    ).toMatchObject({ state: "in-place", why: null });
  });

  it("is gone with its scene, and blocked by a choice the scene does not offer", () => {
    expect(
      state({ ref: { destinationId: "etsy", slotKey: "nope" } }),
    ).toMatchObject({ state: "gone" });
    expect(state({ change: change({ colour: "plaid" }) })).toMatchObject({
      state: "blocked",
      why: expect.stringContaining("plaid"),
    });
  });
});

describe("what the editor's own words keep a change from", () => {
  const camera = { knobs: { camera: "overhead" as const } };

  it("is only what they write over", () => {
    const lighting = { prompt: false, fields: ["lighting" as const] };
    expect(heldBack(camera, lighting)).toEqual({
      inert: { prompt: false, fields: [] },
      reads: true,
    });
    const both = { knobs: { ...camera.knobs, light: "warm" as const } };
    expect(heldBack(both, lighting)).toEqual({ inert: lighting, reads: true });
    const composition = { prompt: false, fields: ["composition" as const] };
    expect(heldBack(camera, composition).reads).toBe(false);
    expect(heldBack({ colour: "birch" }, composition).reads).toBe(true);
  });

  it("is all of it for a scene with its own prompt", () => {
    expect(heldBack(camera, { prompt: true, fields: [] }).reads).toBe(false);
  });
});
