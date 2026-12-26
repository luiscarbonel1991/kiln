import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  boardRows,
  ProjectBoard,
  waitingCardIds,
} from "@/components/projects/project-board";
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/projects/p-1",
  useSearchParams: () => new URLSearchParams(),
}));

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

// Boards drawn whole: slow on a busy machine.
describe("the Realism row on the board", { timeout: 30_000 }, () => {
  type Realism = "composed" | "generated";
  const OWNER = {
    whose: "studio" as const,
    spentMicros: 0,
    reservedMicros: 0,
    capMicros: 10_000_000,
  };
  const MEMBER = { whose: "member" as const, ask: "Ana" };
  const scenes = ["etsy.hero", "etsy.in-use", "etsy.lifestyle"];
  const DIALS = [...scenes, "etsy.detail", "etsy.gift", "instagram.hook"];
  function draw(
    over: Record<string, unknown> = {},
    realism?: Realism,
    of: Product = product,
  ): string {
    const drawn = {
      ...board,
      plan: { ...plan, ...(realism ? { realism } : {}) },
    };
    return renderToStaticMarkup(
      createElement(ProjectBoard, {
        projectId: "p-1",
        board: drawn,
        product: of,
        jobs: {},
        generation: { version: "v", batch: null, active: false },
        limit: OWNER,
        estimate: null,
        quotes: Object.fromEntries(
          board.cards.map((c) => [
            c.id,
            { typicalMicros: 60_000, maxMicros: 90_000 },
          ]),
        ),
        mode: "mock",
        brand: null,
        notes: [],
        drift: null,
        earlier: [],
        mocks: [],
        ownPrompts: [],
        listingPrice: null,
        searchSources: {},
        today: "2026-12-13",
        shop: null,
        cost: null,
        ...over,
      } as unknown as Parameters<typeof ProjectBoard>[0]),
    )
      .replaceAll("&#x27;", "'")
      .replaceAll("<!-- -->", "");
  }
  const panels = (markup: string) =>
    new Map<string, string>(
      markup.split("<section ").flatMap((part) => {
        const id = part.match(/^[^>]*data-testid="slot-([a-z]+)-([a-z-]+)"/);
        return id && part.includes("</footer>")
          ? [[`${id[1]}.${id[2]}`, part.split("</footer>")[0]] as const]
          : [];
      }),
    );
  const rowOf = (panel: string, frame: string) => {
    const id = `realism-${frame.replace(".", "-")}`;
    const tag = (key: string) =>
      panel.match(
        new RegExp(`<button\\b[^>]*data-testid="${id}-${key}"[^>]*>`),
      )?.[0];
    const [composed, generated] = [tag("composed"), tag("generated")];
    if (!composed || !generated) return null;
    return {
      on: composed.includes('data-state="on"')
        ? "composed"
        : generated.includes('data-state="on"')
          ? "generated"
          : null,
      composable: !/disabled=""/.test(composed),
      everywhere: panel.includes(`data-testid="${id}-everywhere"`),
    };
  };

  it("a project with no realism shows Generated marked and everything else as before", () => {
    const markup = draw();
    const all = panels(markup);
    expect(all.size).toBe(plan.destinations.flatMap((d) => d.slots).length);
    for (const [frame, panel] of all) {
      const row = rowOf(panel, frame);
      if (!DIALS.includes(frame)) {
        expect(row, frame).toBeNull();
        expect(panel, frame).not.toContain("Realism");
        continue;
      }
      expect(row, frame).toEqual({
        on: "generated",
        composable: ![`etsy.detail`, "etsy.gift"].includes(frame),
        everywhere: false,
      });
      // The first control of the panel, above the camera and the light.
      const at = panel.indexOf("Realism");
      const tuned = panel.search(/data-testid="tune-/);
      if (tuned > -1) expect(at, frame).toBeLessThan(tuned);
      // Its take is asked for as before.
      expect(panel).toContain(
        `data-testid="slot-${frame.replace(".", "-")}-generate"`,
      );
      expect(panel).not.toMatch(
        /data-testid="composed-[a-z-]+-(make|look|mount|adjust|product|providers)"/,
      );
    }
  });

  it("a project set to Composed marks it where a frame can be composed", () => {
    const all = panels(draw({}, "composed"));
    for (const frame of DIALS) {
      const place = !["etsy.detail", "etsy.gift"].includes(frame);
      const panel = all.get(frame) ?? "";
      expect(rowOf(panel, frame), frame).toEqual({
        on: place ? "composed" : "generated",
        composable: place,
        everywhere: false,
      });
      // One not set in a place keeps its price, and says why.
      expect(
        panel.includes(
          `data-testid="slot-${frame.replace(".", "-")}-generate"`,
        ),
        frame,
      ).toBe(!place);
      if (!place) {
        expect(panel).toContain(
          "Composed is only for frames that show your product in a place; the model draws this one.",
        );
        expect(panel).not.toContain("Only this frame");
      }
    }
  });

  it("a frame switched off shows no row", () => {
    const off = {
      ...plan,
      destinations: plan.destinations.map((d) => ({
        ...d,
        slots: d.slots.map((s) => (s.key === "hero" ? { ...s, off: true } : s)),
      })),
    };
    const all = panels(draw({ board: { ...board, plan: off } }));
    expect(rowOf(all.get("etsy.hero") ?? "", "etsy.hero")).toBeNull();
    expect(rowOf(all.get("etsy.in-use") ?? "", "etsy.in-use")).not.toBeNull();
  });

  it("a product not made from a photo cannot be composed, and says so", () => {
    const drawn = Product.parse({
      ...product,
      source: { kind: "vector", svgUrl: "https://storage.test/plaque.svg" },
    });
    const hero = panels(draw({}, undefined, drawn)).get("etsy.hero") ?? "";
    expect(rowOf(hero, "etsy.hero")).toMatchObject({ composable: false });
    expect(hero).toContain(
      "Composed needs a product made from a photo; this one has none.",
    );
  });

  it("an owner and a member read the same row, and both may turn it", () => {
    for (const realism of [undefined, "composed"] as const) {
      const rows = (limit: object) => {
        const all = panels(draw({ limit }, realism));
        return DIALS.map((frame) => {
          const panel = all.get(frame) ?? "";
          const id = `data-testid="realism-${frame.replace(".", "-")}`;
          const from = panel.indexOf(id);
          return from < 0
            ? null
            : panel.slice(from, panel.lastIndexOf(`${id}-alert"`));
        });
      };
      const owner = rows(OWNER);
      expect(owner.every(Boolean)).toBe(true);
      expect(rows(MEMBER)).toEqual(owner);
    }
  });
});
