import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProjectBoard } from "@/components/projects/project-board";
import { RenderCanvas } from "@/components/studio/render-canvas";
import type { MasterAsset } from "@/domain/master-asset";
import { planProject } from "@/domain/plan";
import { Product } from "@/domain/product";
import { TakeCheck } from "@/domain/qc";
import type { JobView } from "@/domain/queue";
import { slotCards } from "@/lib/project-start";
import { CATALOG } from "@/lib/recipes";

// While a scene is made, its print shows it: the current take blurred, moving
// once the work has started and still while it waits its turn.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/projects/p-1",
  useSearchParams: () => new URLSearchParams(),
}));

const TAKE = "https://storage.test/cards/in-use.png";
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
const cards = slotCards(plan, master, product).map((card) =>
  card.id === "etsy.in-use"
    ? { ...card, outputs: [TAKE], status: "done" as const }
    : card,
);

function draw(job?: Pick<JobView, "status" | "attempt">): string {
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
    jobs: job ? { "etsy.in-use": job } : {},
    generation: { version: "v", batch: null, active: job !== undefined },
    limit: {
      whose: "studio" as const,
      spentMicros: 0,
      reservedMicros: 0,
      capMicros: 10_000_000,
    },
    estimate: null,
    mode: "live" as const,
    brand: null,
    notes: [],
    drift: null,
    earlier: [],
    ownPrompts: [],
    listingPrice: null,
    searchSources: {},
    today: "2026-12-23",
    shop: null,
    cost: null,
    checks: {
      "etsy.in-use": TakeCheck.parse({
        status: "passed",
        checkedAt: "2026-12-23T00:00:00Z",
      }),
    },
    place: { destination: "etsy", tab: "frames", frame: "in-use" },
  };
  return renderToStaticMarkup(
    createElement(
      ProjectBoard,
      props as unknown as Parameters<typeof ProjectBoard>[0],
    ),
  ).replaceAll("<!-- -->", "");
}

const print = (markup: string) => {
  const at = markup.indexOf('data-testid="print-etsy-in-use"');
  return markup.slice(at, markup.indexOf('data-testid="print-', at + 1));
};
const thumb = (markup: string) => {
  const at = markup.indexOf('data-testid="strip-etsy-in-use"');
  return markup.slice(at, markup.indexOf("</button>", at));
};
const said = (markup: string) =>
  markup.match(/<p aria-live="polite" class="sr-only">([^<]*)<\/p>/)?.[1];

describe("a scene being made, on its print", () => {
  it("shows the current take, marked as running, and says so", () => {
    const markup = draw({ status: "running", attempt: 1 });
    expect(print(markup)).toContain('data-making="running"');
    expect(print(markup)).toContain(TAKE);
    expect(print(markup)).toContain(">Generating<");
    expect(print(markup)).toContain("making-veil");
    expect(thumb(markup)).toContain('data-making="running"');
    expect(thumb(markup)).not.toContain("making-veil");
    expect(said(markup)).toMatch(/: Generating$/);
  });

  it("waits still in the queue, under its own word", () => {
    const markup = draw({ status: "queued", attempt: 0 });
    expect(print(markup)).toContain('data-making="waiting"');
    expect(print(markup)).toContain(">Queued<");
    expect(said(markup)).toMatch(/: Queued$/);
  });

  it("says a second try is a second try", () => {
    const markup = draw({ status: "running", attempt: 2 });
    expect(print(markup)).toContain('data-making="running"');
    expect(print(markup)).toContain(">Retrying<");
  });

  it("drops the check's mark: it was read in the take being replaced", () => {
    expect(print(draw())).toContain("wax-corner");
    expect(print(draw({ status: "running", attempt: 1 }))).not.toContain(
      "wax-corner",
    );
  });

  it("a frame nobody is making is left as it is", () => {
    expect(draw()).not.toContain("data-making");
    expect(draw({ status: "done", attempt: 1 })).not.toContain("data-making");
  });
});

describe("a card being made, in the editor", () => {
  const canvas = (over: Partial<Parameters<typeof RenderCanvas>[0]>) =>
    renderToStaticMarkup(
      createElement(RenderCanvas, {
        seed: 1,
        status: "rendering",
        type: "image",
        direction: "In use",
        outputUrl: TAKE,
        testId: "card-x",
        ...over,
      }),
    );

  it("shows its current take blurred, not a veil over a placeholder", () => {
    const markup = canvas({});
    expect(markup).toContain('data-making="running"');
    expect(markup).toContain(TAKE);
    expect(markup).toContain("Generating");
    expect(markup).not.toContain("animate-pulse");
  });

  it("waits still while it is queued", () => {
    const markup = canvas({ making: "waiting", word: "Queued" });
    expect(markup).toContain('data-making="waiting"');
    expect(markup).toContain(">Queued<");
  });

  it("shows the finished take with nothing over it", () => {
    expect(canvas({ status: "done" })).not.toContain("data-making");
  });
});

describe("reduced motion", () => {
  it("keeps every movement of the print behind the maker's preference", () => {
    const css = readFileSync(
      join(import.meta.dirname, "..", "..", "making-print.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const at = css.indexOf("@media (prefers-reduced-motion: no-preference)");
    expect(at).toBeGreaterThan(0);
    expect(css.slice(0, at)).not.toMatch(/animation|transition/);
    expect(css.slice(at)).toMatch(/animation:/);
  });
});
