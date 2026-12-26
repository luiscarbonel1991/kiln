import { describe, expect, it } from "vitest";
import {
  ProjectPlan,
  planProject,
  type SlotView,
  withSlotOff,
} from "@/domain/plan";
import { Product } from "@/domain/product";
import { realismDial } from "@/lib/realism-words";
import { CATALOG } from "@/lib/recipes";

// What a frame's Realism row says: which of the two it is, whether Composed
// can be picked, and the line under it.
const product = Product.parse({
  id: "prod-r",
  sku: "RW-01",
  name: "Hallway piece",
  family: "Home",
  dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
  shape: "rounded rectangle",
  material: "birch plywood",
  treatment: "engraved",
  colours: [{ key: "birch", name: "Birch", face: "#E3C9A0" }],
  defaultColour: "birch",
  typography: { family: "Fraunces" },
  source: { kind: "photo", assetUrl: "https://storage.test/piece.png" },
});
const seeded = planProject({
  product,
  type: "launch",
  destinationIds: ["etsy", "instagram"],
  catalog: CATALOG,
});
type Realism = "composed" | "generated";
const planned = (project?: Realism, own: Record<string, Realism> = {}) =>
  ProjectPlan.parse({
    ...seeded,
    ...(project ? { realism: project } : {}),
    destinations: seeded.destinations.map((d) => ({
      ...d,
      slots: d.slots.map((s) => {
        const realism = own[`${d.destinationId}.${s.key}`];
        return realism ? { ...s, realism } : s;
      }),
    })),
  });
const WAITING: SlotView = { state: "queued", failed: false };

type Input = Parameters<typeof realismDial>[0];
const dial = (
  plan: ProjectPlan,
  frame: string,
  over: Partial<Omit<Input, "plan" | "slot">> = {},
) => {
  const [destinationId, key] = frame.split(".");
  const slot = plan.destinations
    .find((d) => d.destinationId === destinationId)
    ?.slots.find((s) => s.key === key);
  if (!slot) throw new Error(frame);
  return realismDial({
    plan,
    slot,
    photo: true,
    cutouts: true,
    view: WAITING,
    setting: null,
    ...over,
  });
};

const COMPOSED =
  "Your own photo on a generated scene. Best for a flat piece photographed from the front; a see-through or deep one may not look right.";
const GENERATED =
  "The model draws your product. Small details can differ from the real one.";
const PLACE =
  "Composed is only for frames that show your product in a place; the model draws this one.";
const PHOTO = "Composed needs a product made from a photo; this one has none.";
const CUTOUTS =
  "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.";
const NEXT = "This is for the next take.";

describe("a frame's realism row", () => {
  it("the line under it says what the current choice means", () => {
    expect(dial(planned(), "etsy.hero")).toEqual({
      value: "generated",
      composable: true,
      line: GENERATED,
      next: null,
      own: null,
    });
    expect(dial(planned("composed"), "etsy.hero")).toEqual({
      value: "composed",
      composable: true,
      line: COMPOSED,
      next: null,
      own: null,
    });
  });

  it("a frame with no choice to make has no row", () => {
    for (const plan of [planned(), planned("composed")]) {
      for (const frame of [
        "etsy.size",
        "etsy.video",
        "instagram.in-place",
        "instagram.story",
        "instagram.post",
      ]) {
        expect(dial(plan, frame), frame).toBeNull();
      }
      const off = withSlotOff(
        plan,
        { destinationId: "etsy", slotKey: "hero" },
        true,
      );
      expect(
        dial(off, "etsy.hero", { view: { state: "off", failed: false } }),
      ).toBeNull();
    }
  });

  it("composed cannot be picked, and the first reason that applies is the line", () => {
    const why = (
      frame: string,
      over: { photo?: boolean; cutouts?: boolean } = {},
    ) => {
      const d = dial(planned(), frame, over);
      expect(d).toMatchObject({ value: "generated" });
      return d?.composable === false ? d.line : null;
    };
    expect(why("etsy.hero")).toBeNull();
    expect(why("etsy.detail")).toBe(PLACE);
    expect(why("etsy.gift")).toBe(PLACE);
    expect(why("etsy.hero", { photo: false })).toBe(PHOTO);
    expect(why("etsy.hero", { cutouts: false })).toBe(CUTOUTS);
    expect(why("etsy.hero", { photo: false, cutouts: false })).toBe(PHOTO);
    expect(why("etsy.detail", { photo: false, cutouts: false })).toBe(PLACE);
  });

  it("only this frame, when its own choice is not the project's", () => {
    const own = (plan: ProjectPlan, frame: string) => dial(plan, frame)?.own;
    expect(
      own(planned(undefined, { "etsy.hero": "composed" }), "etsy.hero"),
    ).toBe("Only this frame. The project uses Generated.");
    expect(
      own(planned("composed", { "etsy.hero": "generated" }), "etsy.hero"),
    ).toBe("Only this frame. The project uses Composed.");
    // The project's own value, written on the frame, is no difference.
    expect(
      own(planned("composed", { "etsy.hero": "composed" }), "etsy.hero"),
    ).toBeNull();
    expect(own(planned("composed"), "etsy.hero")).toBeNull();
    // Generated only for want of a place: its reason alone.
    expect(dial(planned("composed"), "etsy.detail")).toMatchObject({
      value: "generated",
      composable: false,
      line: PLACE,
      own: null,
    });
  });

  it("for the next take, while one is made; not on a frame with no place of its own", () => {
    const next = (view: SlotView, setting: Input["setting"] = null) =>
      dial(planned(), "etsy.hero", { view, setting })?.next;
    for (const view of [
      { state: "queued", failed: false, inBatch: true },
      { state: "generating", failed: false, inBatch: true },
      { state: "retrying", failed: false, inBatch: true },
    ] as SlotView[]) {
      expect(next(view), view.state).toBe(NEXT);
      // It has no choice to make for the next one.
      expect(
        dial(planned(), "etsy.detail", { view })?.next,
        view.state,
      ).toBeNull();
    }
    for (const state of ["to-review", "approved", "delivered"] as const) {
      expect(
        dial(planned("composed"), "etsy.detail", {
          view: { state, failed: false },
        }),
        state,
      ).toMatchObject({ line: PLACE, next: null });
    }
    for (const setting of ["queued", "running", "retrying"] as const) {
      expect(next(WAITING, setting), setting).toBe(NEXT);
    }
    for (const setting of ["none", "found", "failed", "canceled"] as const) {
      expect(next(WAITING, setting), setting).toBeNull();
    }
    expect(next({ state: "queued", failed: true })).toBeNull();
  });
});
