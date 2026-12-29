import { describe, expect, it } from "vitest";
import { DOOR_TAG } from "@/domain/__tests__/fixtures/door-tag";
import type { Card } from "@/domain/card";
import { buildGenerationRequest } from "@/domain/generation-request";
import type { MasterAsset } from "@/domain/master-asset";
import {
  type PlanSlot,
  type ProjectPlan,
  planProject,
  type SlotRef,
  slotCardId,
  withThreeQuarter,
} from "@/domain/plan";
import { Product } from "@/domain/product";
import { productUnderstanding } from "@/domain/product-understanding";
import { effectiveKnobs, KNOBS, knobText } from "@/domain/scene-knobs";
import { SEED_BRAND } from "@/domain/seed";
import { buildSettingRequest } from "@/domain/setting-request";
import { slotCards } from "@/lib/project-start";
import { CATALOG, findRecipe } from "@/lib/recipes";

const product = Product.parse({
  ...DOOR_TAG,
  dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
  useContexts: ["beside a front door", "a home office desk"],
  source: { kind: "photo", assetUrl: "https://cdn.example.com/tag.png" },
});
const master: MasterAsset = {
  id: "m-1",
  origin: "product",
  sourcePrompt: null,
  assetUrl: "https://cdn.example.com/tag.png",
  mime: "image/png",
};
const plan = planProject({
  product,
  type: "launch",
  destinationIds: ["etsy", "instagram"],
  catalog: CATALOG,
});

// What the frame's scene sends today, as the editor builds it.
function sceneRequest(p: ProjectPlan, at: SlotRef) {
  const card = slotCards(p, master, product).find(
    (c) => c.id === slotCardId(at.destinationId, at.slotKey),
  ) as Card;
  const recipe = findRecipe(card.recipeId);
  if (!recipe) throw new Error(`no recipe ${card.recipeId}`);
  return {
    card,
    request: buildGenerationRequest({
      card,
      master,
      understanding: productUnderstanding(product),
      recipe,
      brand: SEED_BRAND,
    }),
    recipe,
  };
}

function settingRequest(p: ProjectPlan, at: SlotRef) {
  const { card, recipe } = sceneRequest(p, at);
  return buildSettingRequest({
    plan: p,
    ref: at,
    product,
    model: card.model,
    defaults: recipe.fieldDefaults,
  });
}

const slotOf = (p: ProjectPlan, at: SlotRef): PlanSlot => {
  const slot = p.destinations
    .find((d) => d.destinationId === at.destinationId)
    ?.slots.find((s) => s.key === at.slotKey);
  if (!slot) throw new Error("no slot");
  return slot;
};

describe("a setting and its frame's scene", () => {
  it("the setting and the frame's scene card read the same knob clauses and the same place", () => {
    for (const [at, place] of [
      [{ destinationId: "etsy", slotKey: "in-use" }, "beside a front door"],
      [{ destinationId: "etsy", slotKey: "lifestyle" }, "a home office desk"],
      [{ destinationId: "instagram", slotKey: "hook" }, "beside a front door"],
    ] as const) {
      const scene = sceneRequest(plan, at).request.prompt;
      const setting = settingRequest(plan, at);
      const slot = slotOf(plan, at);
      const clauses = Object.values(
        knobText(
          effectiveKnobs(slot.knobs ?? {}, slot.tuned, {}, slot.learned).stops,
        ),
      );
      for (const clause of clauses) {
        expect(scene).toContain(clause);
        // A setting holds the marker where the scene holds the product.
        expect(setting.prompt).toContain(
          clause.replaceAll("the product", "the marker"),
        );
      }
      expect(scene).toContain(place);
      expect(setting.prompt).toContain(place);
      expect(setting.marker.place).toBe(place);
    }
  });

  it("the hero's scene keeps its three-quarter angle; its setting faces the camera", () => {
    const at = { destinationId: "etsy", slotKey: "hero" };
    expect(sceneRequest(plan, at).request.prompt).toContain("three-quarter");
    const setting = settingRequest(plan, at).prompt;
    expect(setting).not.toContain("three-quarter");
    expect(setting).toContain("facing the camera squarely");
  });

  it("where Kiln's view from above sets the frame's camera a little above, the setting keeps the slot's own stop", () => {
    const viewed = withThreeQuarter(plan, {
      assetUrl: "https://cdn.example.com/tag-above.png",
      angleDeg: 30,
      front: master.assetUrl,
    });
    const at = { destinationId: "etsy", slotKey: "lifestyle" };
    const above = KNOBS.camera.stops.above.text;
    expect(sceneRequest(viewed, at).request.prompt).toContain(above);
    const setting = settingRequest(viewed, at);
    expect(setting.prompt).not.toContain(above);
    expect(setting.marker.camera).toBe("any");
  });
});
