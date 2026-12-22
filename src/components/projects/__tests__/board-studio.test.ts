import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BatchEstimate } from "@/components/projects/generation-panel";
import { ProjectBoard } from "@/components/projects/project-board";
import type { MasterAsset } from "@/domain/master-asset";
import { planProject } from "@/domain/plan";
import { Product } from "@/domain/product";
import { slotCards } from "@/lib/project-start";
import { CATALOG } from "@/lib/recipes";
import { studioPlace } from "@/lib/studio-place";

// The project's page as a studio: what each tab says before it is opened,
// and the one next step each frame offers.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/projects/p-1",
  useSearchParams: () => new URLSearchParams(),
}));

const product = Product.parse({
  id: "pkg:PL-01",
  sku: "PL-01",
  name: "Hallway piece",
  family: "Home",
  dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
  shape: "rounded rectangle",
  material: "birch plywood",
  treatment: "engraved",
  colours: [{ key: "birch", name: "Birch", face: "#E3C9A0" }],
  defaultColour: "birch",
  typography: { family: "Fraunces" },
  useContexts: ["beside a front door"],
  source: { kind: "photo", assetUrl: "https://storage.test/piece.png" },
});
const master: MasterAsset = {
  id: "m-1",
  origin: "product",
  sourcePrompt: null,
  assetUrl: "https://storage.test/piece.png",
  mime: "image/png",
};
const plan = planProject({
  product,
  type: "launch",
  destinationIds: ["etsy", "instagram"],
  catalog: CATALOG,
});
const cards = slotCards(plan, master, product).map((card) =>
  card.id === "etsy.in-use"
    ? {
        ...card,
        outputs: ["https://storage.test/cards/in-use.png"],
        status: "done" as const,
      }
    : card,
);
const LIMIT = {
  whose: "studio" as const,
  spentMicros: 0,
  reservedMicros: 0,
  capMicros: 10_000_000,
};

const ESTIMATE: BatchEstimate = {
  count: 1,
  typicalMicros: 60_000,
  maxMicros: 90_000,
  models: [
    { label: "GPT Image 2", quality: "medium", resolution: "2K", count: 1 },
  ],
  fallbacks: [],
  warnings: [],
  cards: [
    {
      cardId: "etsy.hero",
      label: "Marketplace hero",
      model: "GPT Image 2",
      fallbacks: [],
      typicalMicros: 60_000,
      maxMicros: 90_000,
    },
  ],
};

function draw(over: Record<string, unknown> = {}): string {
  const props = {
    projectId: "p-1",
    board: {
      id: "p-1",
      name: "Hallway piece launch",
      type: "launch" as const,
      plan,
      master,
      cards,
    },
    product,
    jobs: {},
    generation: { version: "v", batch: null, active: false },
    limit: LIMIT,
    estimate: ESTIMATE,
    mode: "live" as const,
    brand: null,
    notes: [],
    drift: null,
    earlier: [],
    ownPrompts: [],
    listingPrice: null,
    searchSources: {},
    today: "2026-12-13",
    shop: null,
    cost: null,
    checks: {},
    ...over,
  };
  return renderToStaticMarkup(
    createElement(
      ProjectBoard,
      props as unknown as Parameters<typeof ProjectBoard>[0],
    ),
  )
    .replaceAll("&#x27;", "'")
    .replaceAll("<!-- -->", "");
}

const panel = (markup: string, id: string) => {
  const from = markup.indexOf(`<section aria-label`, 0);
  const at = markup.indexOf(`data-testid="slot-${id}"`, from);
  return markup.slice(at, markup.indexOf("</section>", at));
};

describe("the project's page as a studio", () => {
  it("every part of a destination is a tab that says how it stands", () => {
    const markup = draw();
    const said = (tab: string) =>
      markup
        .split(`data-testid="studio-tab-${tab}"`)[1]
        ?.split("</button>")[0]
        .replace(/^[^>]*>/, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    expect(said("frames")).toBe("Frames 1 to review");
    // The draft leaves out what this product does not say (its price).
    expect(said("text")).toMatch(/^Listing text \d+ to fix$/);
    expect(said("results")).toBe("Results After export");
    expect(said("brief")).toBe("Market brief Optional");
  });

  it("opens on the frame that asks for a decision, or the one its address names", () => {
    const current = /aria-current="true"[^>]*data-testid="([^"]+)"/;
    expect(draw().match(current)?.[1]).toBe("strip-etsy-in-use");
    const place = studioPlace(
      { destination: "etsy", frame: "size" },
      plan.destinations,
    );
    expect(draw({ place }).match(current)?.[1]).toBe("strip-etsy-size");
  });

  it("a waiting scene is generated from its own panel, at the batch's price", () => {
    const hero = panel(draw(), "etsy-hero");
    expect(hero).toContain('data-testid="slot-etsy-hero-generate"');
    expect(hero).toContain("Generate this scene");
    expect(hero).toContain("$0.06");
  });

  it("a scene over the month's limit says so instead of offering to spend", () => {
    const hero = panel(
      draw({ limit: { ...LIMIT, spentMicros: 9_950_000 } }),
      "etsy-hero",
    );
    expect(hero).not.toContain('data-testid="slot-etsy-hero-generate"');
    expect(hero).toContain("over the studio's monthly limit");
  });

  it("a refused batch gives its reason on the waiting scene too", () => {
    const hero = panel(
      draw({ estimate: { refusal: "No key for this model." } }),
      "etsy-hero",
    );
    expect(hero).not.toContain('data-testid="slot-etsy-hero-generate"');
    expect(hero).toContain("No key for this model.");
  });

  it("a frame made from another scene names it and opens it", () => {
    const story = panel(draw(), "instagram-story");
    expect(story).toContain("approve that one first");
    expect(story).toContain('data-testid="slot-instagram-story-go-to-source"');
  });

  it("a take to review is approved from its panel", () => {
    expect(panel(draw(), "etsy-in-use")).toContain(
      'data-testid="slot-etsy-in-use-approve"',
    );
  });
});
