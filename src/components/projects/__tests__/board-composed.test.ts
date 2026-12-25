import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProjectBoard } from "@/components/projects/project-board";
import type { MasterAsset } from "@/domain/master-asset";
import { planProject } from "@/domain/plan";
import { Product } from "@/domain/product";
import { slotCards } from "@/lib/project-start";
import { CATALOG } from "@/lib/recipes";

// A mounted take on the board: in place of the letter check, a note says how
// it was made. The board drawn whole, as the page hands it its props.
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
  destinationIds: ["etsy"],
  catalog: CATALOG,
});
const MOUNTED = "https://storage.test/mounts/hero.png";
const MADE = "https://storage.test/cards/in-use.png";
const cards = slotCards(plan, master, product).map((card) =>
  card.id === "etsy.hero"
    ? { ...card, outputs: [MOUNTED], status: "done" as const }
    : card.id === "etsy.in-use"
      ? { ...card, outputs: [MADE], status: "done" as const }
      : card,
);
const board = {
  id: "p-1",
  name: "Hallway piece launch",
  type: "launch" as const,
  plan,
  master,
  cards,
};

function draw(): string {
  const props = {
    projectId: "p-1",
    board,
    product,
    jobs: {},
    generation: { version: "v", batch: null, active: false },
    limit: { whose: "member" as const, ask: "Ana" },
    estimate: null,
    mode: "mock" as const,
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
    // The mounted take has no check; the made one was left unchecked.
    checks: { "etsy.hero": null, "etsy.in-use": null },
    composed: { "etsy.hero": "GPT Image 2" },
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

describe("a mounted take on the board", () => {
  it("a composed take shows its note and no Check button; a made take keeps its check", () => {
    const markup = draw();
    expect(markup).toContain("composed · your photo on a GPT Image 2 setting");
    expect(markup).not.toContain('data-testid="slot-check-again-etsy.hero"');
    expect(markup).not.toContain('data-testid="slot-check-etsy.hero"');
    expect(markup).toContain('data-testid="slot-check-again-etsy.in-use"');
    expect(markup.match(/composed · your photo on a/g)).toHaveLength(1);
  });
});
