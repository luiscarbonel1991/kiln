import { describe, expect, it } from "vitest";
import {
  generableCardIds,
  parseSettingCardId,
  parseSlotCardId,
  planProject,
  SETTING_CARD_PREFIX,
  sceneCardIds,
  settingCardId,
  settingCardIds,
  settingFrames,
  settingRefusal,
  slotCardId,
  takesPlace,
  withSlotOff,
} from "@/domain/plan";
import { SEED_DESTINATIONS, SEED_SHOT_LISTS } from "@/domain/seed";
import { DOOR_TAG } from "./fixtures/door-tag";

const catalog = { destinations: SEED_DESTINATIONS, shotLists: SEED_SHOT_LISTS };
const product = {
  ...DOOR_TAG,
  useContexts: ["a front door", "a home office desk"],
};
// A launch on Etsy and Instagram: Etsy's hero (a setting knob), in-use and
// lifestyle stand in a place; its detail and gift do not. Instagram's hook
// stands in a place; its in-place and detail are Etsy's scenes shared, its
// story and post re-frame other scenes.
const plan = planProject({
  product,
  type: "launch",
  destinationIds: ["etsy", "instagram"],
  catalog,
});
const ref = (destinationId: string, slotKey: string) => ({
  destinationId,
  slotKey,
});
const IN_PLACE = "Only a frame set in a place has a setting of its own.";

describe("a frame's setting card id", () => {
  it("a setting card id is its frame's id under a prefix, and reads back to the frame", () => {
    expect(SETTING_CARD_PREFIX).toBe("setting:");
    expect(settingCardId("etsy", "hero")).toBe("setting:etsy.hero");
    expect(settingCardId("etsy", "in-use")).toBe(
      `${SETTING_CARD_PREFIX}${slotCardId("etsy", "in-use")}`,
    );
    expect(parseSettingCardId("setting:etsy.hero")).toEqual(
      ref("etsy", "hero"),
    );
    expect(parseSettingCardId(settingCardId("instagram", "hook"))).toEqual(
      ref("instagram", "hook"),
    );
    expect(parseSettingCardId("etsy.hero")).toBeNull();
    expect(parseSettingCardId("setting:")).toBeNull();
    expect(parseSettingCardId("setting:etsy")).toBeNull();
  });

  it("a setting card id is never read as a frame", () => {
    expect(parseSlotCardId("setting:etsy.hero")).toBeNull();
    expect(parseSlotCardId(settingCardId("instagram", "hook"))).toBeNull();
    // A frame's own id still reads as before.
    expect(parseSlotCardId("etsy.hero")).toEqual(ref("etsy", "hero"));
  });

  it("the scenes' queue never offers a setting card id", () => {
    const queued = [...generableCardIds(plan), ...sceneCardIds(plan)];
    expect(queued.length).toBeGreaterThan(0);
    expect(queued.some((id) => id.startsWith(SETTING_CARD_PREFIX))).toBe(false);
    for (const id of settingCardIds(plan)) {
      expect(generableCardIds(plan)).not.toContain(id);
      expect(sceneCardIds(plan)).not.toContain(id);
    }
  });
});

describe("which frames have a setting", () => {
  it("only scene frames set in a place, not versions, have settings; an off one is listed but not runnable", () => {
    expect(settingFrames(plan)).toEqual([
      ref("etsy", "hero"),
      ref("etsy", "in-use"),
      ref("etsy", "lifestyle"),
      ref("instagram", "hook"),
    ]);
    expect(settingCardIds(plan)).toEqual([
      "setting:etsy.hero",
      "setting:etsy.in-use",
      "setting:etsy.lifestyle",
      "setting:instagram.hook",
    ]);

    const off = withSlotOff(plan, ref("etsy", "in-use"), true);
    expect(settingFrames(off)).toContainEqual(ref("etsy", "in-use"));
    expect(settingCardIds(off)).not.toContain("setting:etsy.in-use");
    expect(settingCardIds(off)).toContain("setting:etsy.hero");
  });

  it("a scene takes a place when it offers a setting or names the place of use", () => {
    const slot = (destinationId: string, key: string) => {
      const found = plan.destinations
        .find((d) => d.destinationId === destinationId)
        ?.slots.find((s) => s.key === key);
      if (!found) throw new Error(`no ${destinationId}.${key}`);
      return found;
    };
    expect(takesPlace(slot("etsy", "hero"))).toBe(true);
    expect(takesPlace(slot("etsy", "in-use"))).toBe(true);
    expect(takesPlace(slot("instagram", "hook"))).toBe(true);
    expect(takesPlace(slot("etsy", "detail"))).toBe(false);
    expect(takesPlace(slot("etsy", "gift"))).toBe(false);
  });

  it("a frame that cannot have a setting says why, in the maker's words", () => {
    expect(settingRefusal(plan, ref("etsy", "hero"))).toBeNull();
    expect(settingRefusal(plan, ref("instagram", "hook"))).toBeNull();
    // A close look, gift-ready on a surface: no place to leave.
    expect(settingRefusal(plan, ref("etsy", "detail"))).toBe(IN_PLACE);
    expect(settingRefusal(plan, ref("etsy", "gift"))).toBe(IN_PLACE);
    // A version, an exact frame, a video, a shared frame, no such frame.
    expect(settingRefusal(plan, ref("instagram", "story"))).toBe(IN_PLACE);
    expect(settingRefusal(plan, ref("instagram", "post"))).toBe(IN_PLACE);
    expect(settingRefusal(plan, ref("etsy", "colours"))).toBe(IN_PLACE);
    expect(settingRefusal(plan, ref("etsy", "video"))).toBe(IN_PLACE);
    expect(settingRefusal(plan, ref("instagram", "in-place"))).toBe(IN_PLACE);
    expect(settingRefusal(plan, ref("etsy", "nope"))).toBe(IN_PLACE);
    expect(settingRefusal(plan, ref("nowhere", "hero"))).toBe(IN_PLACE);

    const off = withSlotOff(plan, ref("etsy", "hero"), true);
    expect(settingRefusal(off, ref("etsy", "hero"))).toBe(
      "Switch this frame on to make its setting.",
    );
  });
});
