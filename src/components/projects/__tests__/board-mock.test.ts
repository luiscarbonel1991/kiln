import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProjectBoard } from "@/components/projects/project-board";
import type { MasterAsset } from "@/domain/master-asset";
import { MOCK_MARK, mockWords } from "@/domain/mock-take";
import { planProject } from "@/domain/plan";
import { Product } from "@/domain/product";
import type { TakeCheck } from "@/domain/qc";
import type { JobView } from "@/domain/queue";
import { slotCards } from "@/lib/project-start";
import { CATALOG } from "@/lib/recipes";

// A take a mock run made, on the board: it says so on the print and beside it,
// whatever run shows it. The board drawn whole, as the page hands it its props.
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
const MOCK = "https://storage.test/cards/hero.png";
const MADE = "https://storage.test/cards/in-use.png";
const cards = slotCards(plan, master, product).map((card) =>
  card.id === "etsy.hero"
    ? { ...card, outputs: [MOCK], status: "done" as const }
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

function draw(input: {
  mode: "live" | "mock";
  mocks: string[];
  jobs?: Record<string, JobView>;
  checks?: Record<string, TakeCheck | null>;
  composed?: Record<string, string>;
  video?: string;
}): string {
  const props = {
    projectId: "p-1",
    board: input.video
      ? {
          ...board,
          cards: cards.map((card) =>
            card.id === "etsy.video"
              ? { ...card, outputs: [input.video], status: "done" as const }
              : card,
          ),
        }
      : board,
    product,
    jobs: input.jobs ?? {},
    generation: { version: "v", batch: null, active: false },
    limit: { whose: "member" as const, ask: "Ana" },
    estimate: null,
    mode: input.mode,
    mocks: input.mocks,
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
    checks: input.checks ?? { "etsy.hero": null, "etsy.in-use": null },
    composed: input.composed ?? {},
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

const count = (markup: string, text: string) => markup.split(text).length - 1;

describe("a mock run's take on the board", () => {
  it("is marked on its print and in its panel, and the other take is not", () => {
    const markup = draw({ mode: "mock", mocks: [MOCK] });
    expect(count(markup, `>${MOCK_MARK}</span>`)).toBe(1);
    expect(markup).toContain('data-testid="slot-mock-etsy.hero"');
    expect(markup).not.toContain('data-testid="slot-mock-etsy.in-use"');
  });

  it("is marked on a live run too: the mark is the take's, not the run's", () => {
    expect(draw({ mode: "live", mocks: [MOCK] })).toContain(MOCK_MARK);
  });

  it("a real take carries no mark, on a live run or a mock one", () => {
    for (const mode of ["live", "mock"] as const) {
      const markup = draw({ mode, mocks: [] });
      expect(markup).not.toContain(MOCK_MARK);
      expect(markup).not.toContain("slot-mock-");
    }
  });

  it("carries no wax tick, which would vouch for a scene nobody made", () => {
    const passed: TakeCheck = {
      status: "passed",
      engine: "fake",
      lines: [],
      problems: [],
      notes: [],
      checkedAt: "2026-12-25T10:00:00.000Z",
    };
    const checks = { "etsy.hero": passed };
    expect(draw({ mode: "live", mocks: [], checks })).toContain("wax-corner");
    expect(draw({ mode: "live", mocks: [MOCK], checks })).not.toContain(
      "wax-corner",
    );
  });

  it("is marked in the strip too, to the eye and to a screen reader", () => {
    const markup = draw({ mode: "live", mocks: [MOCK] });
    expect(count(markup, 'data-testid="strip-mock"')).toBe(1);
    expect(markup).toMatch(
      /aria-label="Etsy photo 1, [^"]*a mock, not generated"/,
    );
    expect(markup).not.toMatch(
      /aria-label="Etsy photo 2, [^"]*a mock, not generated"/,
    );
  });

  it("is credited to no model, and its letters are not vouched for", () => {
    const checks: Record<string, TakeCheck | null> = { "etsy.hero": null };
    const plain = draw({ mode: "live", mocks: [], checks });
    expect(plain).toContain('data-testid="slot-check-etsy.hero"');
    const mock = draw({ mode: "live", mocks: [MOCK], checks });
    expect(mock).not.toContain('data-testid="slot-check-etsy.hero"');
    const composed = { "etsy.hero": "Nano Banana 2.1" };
    const markup = draw({ mode: "live", mocks: [MOCK], checks, composed });
    expect(markup).toContain("composed · your photo on a mock setting");
    expect(markup).not.toContain("on a Nano Banana 2.1 setting");
  });

  it("a video put together from mock scenes says that, clear of its player", () => {
    const video = "https://storage.test/mock-cards/stills/clip.mp4";
    const { mark, line } = mockWords(video);
    const markup = draw({ mode: "live", mocks: [], video });
    expect(count(markup, `>${mark}</span>`)).toBe(1);
    expect(markup).toContain(line);
    expect(markup).toMatch(
      /aria-label="Etsy video, [^"]*, made with mock scenes"/,
    );
    expect(markup).toMatch(
      new RegExp(`class="[^"]*\\btop-2\\.5[^"]*"[^>]*>${mark}<`),
    );
    const real = "https://storage.test/stills/clip.mp4";
    expect(draw({ mode: "mock", mocks: [], video: real })).not.toContain(mark);
  });

  it("keeps the mark when the take after it failed", () => {
    const markup = draw({
      mode: "live",
      mocks: [MOCK],
      jobs: { "etsy.hero": { status: "failed", attempt: 1, error: "down" } },
    });
    expect(markup).toContain(">Last\u00a0take\u00a0failed\u00a0· mock</span>");
    expect(markup).toContain('data-testid="slot-mock-etsy.hero"');
  });
});
