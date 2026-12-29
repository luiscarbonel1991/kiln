import { describe, expect, it } from "vitest";
import {
  type SettingGenerationRequest,
  SettingGenerationRequest as SettingRequestSchema,
} from "@/domain/generation-request";
import type { ModelConfig } from "@/domain/model-config";
import {
  type PlanSlot,
  type ProjectPlan,
  planProject,
  type SlotRef,
  settingFrames,
  withSlotOff,
  withSlotTuning,
  withThreeQuarter,
} from "@/domain/plan";
import { Product } from "@/domain/product";
import { effectiveKnobs, KNOBS, knobText } from "@/domain/scene-knobs";
import { markerAsk } from "@/domain/scene-marker";
import { SEED_DESTINATIONS, SEED_SHOT_LISTS } from "@/domain/seed";
import {
  buildSettingRequest,
  SETTING_NEGATIVE,
  settingPlace,
} from "@/domain/setting-request";
import { DOOR_TAG } from "./fixtures/door-tag";

// A product whose name, wording, colours and material are words no prompt
// would write on its own, so any of them leaking into a setting shows.
const product = Product.parse({
  ...DOOR_TAG,
  name: "Zephyrine Quillmark plaque",
  dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
  shape: "rounded rectangle plaque",
  material: "obsidian marquetry resin",
  colours: [
    { key: "saffron", name: "Saffron Dusk", face: "#D9A13B", inlay: "#1A1918" },
    {
      key: "cobalt",
      name: "Cobalt Nightfall",
      face: "#1F3A8A",
      inlay: "#F7F7F5",
    },
  ],
  defaultColour: "saffron",
  wording: [
    { label: "Family", maxChars: 20, example: "Hollowbrook Vantasser" },
    { label: "Number", maxChars: 6, example: "4471" },
  ],
  styleName: "Hollowbrook Vantasser",
  useContexts: ["beside a front door", "a home office desk"],
});

const catalog = { destinations: SEED_DESTINATIONS, shotLists: SEED_SHOT_LISTS };
const plan = planProject({
  product,
  type: "launch",
  destinationIds: ["etsy", "instagram"],
  catalog,
});

const model: ModelConfig = {
  provider: "openai",
  model: "gpt-image-2",
  aspect: "1:1",
  guidance: 7.5,
  strength: 0.65,
  quality: "medium",
};
const ref = (destinationId: string, slotKey: string): SlotRef => ({
  destinationId,
  slotKey,
});
const build = (at: SlotRef, over: Partial<{ plan: ProjectPlan }> = {}) =>
  buildSettingRequest({
    plan: over.plan ?? plan,
    ref: at,
    product,
    model,
    defaults: { scene: "soft neutral sweep", composition: "centered top-down" },
  });
const slotOf = (p: ProjectPlan, at: SlotRef): PlanSlot => {
  const slot = p.destinations
    .find((d) => d.destinationId === at.destinationId)
    ?.slots.find((s) => s.key === at.slotKey);
  if (!slot) throw new Error(`no ${at.destinationId}.${at.slotKey}`);
  return slot;
};
const withSlot = (
  p: ProjectPlan,
  at: SlotRef,
  update: (s: PlanSlot) => PlanSlot,
): ProjectPlan => ({
  ...p,
  destinations: p.destinations.map((d) =>
    d.destinationId !== at.destinationId
      ? d
      : {
          ...d,
          slots: d.slots.map((s) => (s.key === at.slotKey ? update(s) : s)),
        },
  ),
});
const words = (r: SettingGenerationRequest) =>
  `${r.prompt}\n${r.negative}`.toLowerCase();

describe("a setting request", () => {
  it("a setting is a text-to-image request at the frame's model and aspect, asked at 2K, with no reference or image inputs", () => {
    // The in-use frame is 4:5; the card's model was drafted at 1:1.
    const request = build(ref("etsy", "in-use"));
    expect(request.kind).toBe("setting");
    expect(request.model).toEqual({ ...model, aspect: "4:5", size: "2k" });
    expect(request).not.toHaveProperty("masterAssetUrl");
    expect(request).not.toHaveProperty("imageInputs");
    expect(request).not.toHaveProperty("look");
    expect(request).not.toHaveProperty("test");
    expect(SettingRequestSchema.parse(request)).toEqual(request);
    expect(build(ref("instagram", "hook")).model).toMatchObject({
      aspect: "4:5",
      size: "2k",
      provider: "openai",
      model: "gpt-image-2",
    });
  });

  it("it carries the frame's own knob clauses and the place its scene stands in", () => {
    const at = ref("etsy", "in-use");
    const slot = slotOf(plan, at);
    const stops = effectiveKnobs(
      slot.knobs ?? {},
      slot.tuned,
      {},
      slot.learned,
    ).stops;
    const request = build(at);
    for (const clause of Object.values(knobText(stops))) {
      expect(request.prompt).toContain(clause);
    }
    // Etsy's hero stands on a sweep, so in-use takes the first place of use
    // and lifestyle the next.
    expect(request.prompt).toContain("beside a front door");
    expect(request.marker.place).toBe("beside a front door");
    expect(build(ref("etsy", "lifestyle")).marker.place).toBe(
      "a home office desk",
    );

    // The maker's own stop replaces the slot's.
    const tuned = withSlotTuning(plan, at, { knob: "light", stop: "warm" });
    const warm = build(at, { plan: tuned });
    expect(warm.prompt).toContain(KNOBS.light.stops.warm.text);
    expect(warm.prompt).not.toContain(KNOBS.light.stops.window.text);

    // A frame's own place wins.
    const own = withSlot(plan, at, (s) => ({ ...s, place: "a garden gate" }));
    expect(build(at, { plan: own }).marker.place).toBe("a garden gate");
    expect(build(at, { plan: own }).prompt).toContain("a garden gate");
  });

  it("a setting skips Kiln's camera pick: the slot's default, a kept lesson's or the maker's own stop instead", () => {
    const above = KNOBS.camera.stops.above.text;
    const viewed = withThreeQuarter(plan, {
      assetUrl: "https://storage.test/above.png",
      angleDeg: 30,
      front: "https://storage.test/front.png",
    });
    // The lifestyle frame offers the camera at "any": Kiln's pick would set
    // it a little above once the view from above exists.
    const at = ref("etsy", "lifestyle");
    const request = build(at, { plan: viewed });
    expect(request.prompt).not.toContain(above);
    expect(request.marker.camera).toBe("any");

    // The in-use frame's default (eye level) stays.
    const inUse = build(ref("etsy", "in-use"), { plan: viewed });
    expect(inUse.prompt).toContain(KNOBS.camera.stops.eye.text);
    expect(inUse.prompt).not.toContain(above);
    expect(inUse.marker.camera).toBe("eye");

    // A kept lesson's stop applies.
    const learned = withSlot(viewed, at, (s) => ({
      ...s,
      learned: { camera: "overhead" },
    }));
    expect(build(at, { plan: learned }).prompt).toContain(
      KNOBS.camera.stops.overhead.text,
    );
    expect(build(at, { plan: learned }).marker.camera).toBe("overhead");
    // Seen from above, the marker's sides do not run along the picture's.
    expect(build(at, { plan: learned }).prompt).not.toContain("parallel");

    // The maker's own "a little above" applies too.
    const chosen = withSlotTuning(viewed, at, {
      knob: "camera",
      stop: "above",
    });
    expect(build(at, { plan: chosen }).prompt).toContain(above);
    expect(build(at, { plan: chosen }).marker.camera).toBe("above");
  });

  it("it asks for a blank matte magenta marker of the product's shape and real size, facing the camera, and nothing else magenta or pink", () => {
    const at = ref("etsy", "in-use");
    const request = build(at);
    expect(request.prompt).toContain("solid matte magenta");
    expect(request.prompt).toContain("rounded rectangle plaque");
    expect(request.prompt).toContain("5 x 3 in");
    expect(request.prompt).toContain("1/4 in thick");
    expect(request.prompt).toContain("facing the camera");
    expect(request.prompt).toContain("completely blank");
    expect(request.prompt).toContain(
      "Nothing else in the scene is magenta or pink",
    );

    const slot = slotOf(plan, at);
    expect(request.marker).toEqual(
      markerAsk(
        product,
        effectiveKnobs(slot.knobs ?? {}, slot.tuned, {}, slot.learned).stops,
        "beside a front door",
      ),
    );

    // No thickness known: none is asked.
    const flat = buildSettingRequest({
      plan,
      ref: at,
      product: Product.parse({
        ...product,
        dimensions: { w: 5, h: 3, unit: "in" },
      }),
      model,
    });
    expect(flat.prompt).toContain("5 x 3 in");
    expect(flat.prompt).not.toContain(" thick");
  });

  it("says which side is the width and which way the marker lies, for a wide, a tall and a square product, in inches and in millimetres", () => {
    const asked = (w: number, h: number, unit: "in" | "mm") =>
      buildSettingRequest({
        plan,
        ref: ref("etsy", "in-use"),
        product: Product.parse({ ...product, dimensions: { w, h, unit } }),
        model,
      }).prompt;
    const wide = asked(15, 10, "in");
    expect(wide).toContain("15 x 10 in (15 in wide and 10 in tall");
    expect(wide).toContain("its long side running left to right");
    expect(wide).not.toMatch(/lying|flat on/);
    expect(wide).toContain("its width 1.5 times its height");
    const tall = asked(200, 300, "mm");
    expect(tall).toContain("200 x 300 mm (200 mm wide and 300 mm tall");
    expect(tall).toContain("its long side running up and down");
    expect(tall).toContain("its height 1.5 times its width");
    for (const square of [asked(4, 4, "in"), asked(4, 4.1, "in")]) {
      expect(square).toContain("as wide as it is tall");
      expect(square).not.toContain("horizontally");
      expect(square).not.toContain("upright");
    }
  });

  it("no setting asks for the product's own angle or for it to fill the frame: only the place and the marker are composed", () => {
    for (const at of settingFrames(plan)) {
      const request = buildSettingRequest({
        plan,
        ref: at,
        product,
        model,
        defaults: {
          scene: "soft neutral sweep",
          composition: "the product at a slight three-quarter angle",
        },
      });
      expect(request.prompt).not.toContain("three-quarter");
      expect(request.prompt).not.toContain("the product sharp");
      expect(request.prompt).not.toContain("the product the clear");
      expect(request.prompt).not.toContain("slight angle");
      expect(request.prompt).not.toContain("filling most of the frame");
      expect(request.prompt).not.toContain("its whole face");
      expect(
        request.prompt.replace("mounted where the product goes", ""),
      ).not.toContain("the product");
      expect(request.prompt).toContain(
        slotOf(plan, at).textTemplate
          ? "the marker centred low in the frame, clean calm space across the top for a short headline"
          : slotOf(plan, at).knobs?.distance === "close"
            ? "the marker centred and close to the camera, its four edges well inside the frame"
            : "the place seen whole, the marker at its real size in it",
      );
      expect(
        request.prompt.split(
          "facing the camera squarely, its edges parallel to the picture's",
        ),
      ).toHaveLength(2);
      expect(request.prompt).toContain("solid matte magenta");
    }
    expect(slotOf(plan, ref("instagram", "hook")).textTemplate).toBeTruthy();
  });

  it("in a place that names a door the marker is sized against it", () => {
    const request = build(ref("etsy", "in-use"));
    expect(request.prompt).toContain("about 1/7 as wide as the door");
    // A place that names no object Kiln knows: the everyday reference.
    const lifestyle = build(ref("etsy", "lifestyle"));
    expect(lifestyle.prompt).not.toContain("as wide as the");
    expect(lifestyle.prompt).toContain("against every object around it");
  });

  it("a frame with no composition of its own sees the place whole, never the product filling the frame", () => {
    const at = ref("etsy", "in-use");
    const bare = withSlot(plan, at, ({ composition: _c, ...s }) => ({
      ...s,
      tuned: { light: "any" },
    }));
    const request = buildSettingRequest({
      plan: bare,
      ref: at,
      product,
      model,
    });
    expect(request.prompt).toContain(
      "the place seen whole, the marker at its real size in it",
    );
    expect(request.prompt).toContain("soft natural light");
    expect(request.prompt).not.toContain(
      "the product centered, filling most of the frame",
    );
  });

  it("it never names the product, its wording, its colours, its material, or the scene's own size cue", () => {
    for (const at of settingFrames(plan)) {
      const text = words(build(at));
      expect(text).not.toContain("zephyrine");
      expect(text).not.toContain("quillmark");
      expect(text).not.toContain("hollowbrook");
      expect(text).not.toContain("vantasser");
      expect(text).not.toContain("4471");
      expect(text).not.toContain("saffron");
      expect(text).not.toContain("cobalt");
      expect(text).not.toContain("obsidian");
      expect(text).not.toContain("marquetry");
      expect(text).not.toContain("the product true to its real size");
    }
  });

  it("what it must never show names text, logos, people and any other magenta or pink object", () => {
    for (const negative of [
      SETTING_NEGATIVE,
      build(ref("etsy", "in-use")).negative,
    ]) {
      expect(negative).toContain("text");
      expect(negative).toContain("logos");
      expect(negative).toContain("people");
      expect(negative).toContain("any other magenta or pink object");
    }
  });

  it("a frame that cannot have a setting is refused", () => {
    expect(() => build(ref("etsy", "detail"))).toThrow();
    expect(() => build(ref("instagram", "story"))).toThrow();
    expect(() => build(ref("etsy", "colours"))).toThrow();
    const off = withSlotOff(plan, ref("etsy", "hero"), true);
    expect(() => build(ref("etsy", "hero"), { plan: off })).toThrow();
  });
});

describe("where a setting stands, for its panel", () => {
  it("the place the setting's direction names, the backdrop by its board name, or nothing", () => {
    // The same place the request's marker asks for.
    for (const key of ["in-use", "lifestyle"]) {
      expect(settingPlace(plan, ref("etsy", key), product)).toBe(
        build(ref("etsy", key)).marker.place,
      );
    }
    expect(settingPlace(plan, ref("etsy", "in-use"), product)).toBe(
      "beside a front door",
    );
    // Etsy's hero stands on a sweep: no place, so the backdrop is named.
    expect(build(ref("etsy", "hero")).marker.place).toBeNull();
    expect(settingPlace(plan, ref("etsy", "hero"), product)).toBe(
      `on a ${KNOBS.setting.stops.sweep.short}`,
    );
    // A frame with neither, or no such frame, has none.
    const anySetting = withSlot(plan, ref("etsy", "hero"), (s) => ({
      ...s,
      knobs: { ...s.knobs, setting: "any" },
      scene: "a quiet still life",
    }));
    expect(settingPlace(anySetting, ref("etsy", "hero"), product)).toBeNull();
    expect(settingPlace(plan, ref("etsy", "nowhere"), product)).toBeNull();
  });
});
