import { describe, expect, it } from "vitest";
import { boardRows, waitingCardIds } from "@/components/projects/project-board";
import type { MasterAsset } from "@/domain/master-asset";
import {
  approveSlot,
  parseSlotCardId,
  planProject,
  SETTING_CARD_PREFIX,
  settingCardId,
} from "@/domain/plan";
import { Product } from "@/domain/product";
import type { JobView } from "@/domain/queue";
import { slotCards } from "@/lib/project-start";
import { CATALOG } from "@/lib/recipes";

const product = Product.parse({
  id: "pkg:HP-01",
  sku: "HP-01",
  name: "Hallway plaque",
  family: "Home",
  dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
  shape: "rounded rectangle plaque",
  material: "birch plywood",
  treatment: "engraved",
  colours: [{ key: "birch", name: "Birch", face: "#E3C9A0" }],
  defaultColour: "birch",
  typography: { family: "Fraunces" },
  useContexts: ["beside a front door"],
  source: { kind: "photo", assetUrl: "https://cdn.example.com/plaque.png" },
});
const master: MasterAsset = {
  id: "m-1",
  origin: "product",
  sourcePrompt: null,
  assetUrl: "https://cdn.example.com/plaque.png",
  mime: "image/png",
};
const plan = planProject({
  product,
  type: "launch",
  destinationIds: ["etsy", "instagram"],
  catalog: CATALOG,
});
const board = {
  id: "p-1",
  name: "Hallway plaque launch",
  type: "launch" as const,
  plan,
  master,
  cards: slotCards(plan, master, product),
};

describe("a setting on the board", () => {
  it("a setting job changes no frame's state, its approval or the scenes waiting to be generated", () => {
    const settings: Record<string, JobView> = {
      [settingCardId("etsy", "hero")]: { status: "running", attempt: 1 },
      [settingCardId("etsy", "in-use")]: {
        status: "failed",
        attempt: 1,
        error: "OpenAI answered 503",
      },
      [settingCardId("etsy", "lifestyle")]: { status: "done", attempt: 1 },
      [settingCardId("instagram", "hook")]: { status: "queued", attempt: 0 },
    };
    const quiet = boardRows(board, {});
    const busy = boardRows(board, settings);
    const views = (rows: ReturnType<typeof boardRows>) =>
      rows.map((r) => r.slots.map((s) => [s.cardId, s.view, s.onView]));
    expect(views(busy)).toEqual(views(quiet));
    expect(
      busy.flatMap((r) => r.slots).some((s) => s.view.inBatch === true),
    ).toBe(false);

    expect(waitingCardIds(busy)).toEqual(waitingCardIds(quiet));
    expect(
      waitingCardIds(busy).some((id) => id.startsWith(SETTING_CARD_PREFIX)),
    ).toBe(false);

    // No setting id reads as a frame, so nothing approves or delivers it.
    for (const id of Object.keys(settings)) {
      expect(parseSlotCardId(id)).toBeNull();
    }
    const take = "https://storage.test/cards/hero-take.png";
    const approved = approveSlot(
      plan,
      { destinationId: "etsy", slotKey: "hero" },
      { status: "done", outputs: [take] },
    );
    const hero = approved.destinations[0].slots.find((s) => s.key === "hero");
    expect(hero?.approvedOutput).toBe(take);
  });
});
