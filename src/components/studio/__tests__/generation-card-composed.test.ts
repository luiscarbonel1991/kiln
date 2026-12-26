import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GenerationCard } from "@/components/studio/generation-card";
import type { MasterAsset } from "@/domain/master-asset";
import { planProject } from "@/domain/plan";
import { Product } from "@/domain/product";
import type { JobView } from "@/domain/queue";
import { neutralUnderstanding } from "@/domain/understanding";
import { slotCards } from "@/lib/project-start";
import { CATALOG } from "@/lib/recipes";

// The card editor on a frame set to Composed: its take is made on the board.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/projects/p-1/editor",
  useSearchParams: () => new URLSearchParams(),
}));
// A static render reads the store as it was made, not as a test set it: here
// it reads what the store holds, with what the editor's page put in it.
const set = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock("@/store/project", async (original) => {
  const real = await original<typeof import("@/store/project")>();
  const read = () => ({ ...real.useProject.getState(), ...set.state });
  return {
    ...real,
    useProject: Object.assign(
      (pick: (state: ReturnType<typeof read>) => unknown) => pick(read()),
      { ...real.useProject, getState: read },
    ),
  };
});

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
  type: "listing-kit",
  destinationIds: ["etsy"],
  catalog: CATALOG,
});
const cards = slotCards(plan, master, product);

const STATES = {
  draft: { status: "draft", outputs: [] },
  done: { status: "done", outputs: ["https://storage.test/cards/a.png"] },
  error: { status: "error", outputs: [] },
} as const;

function draw(
  id: string,
  state: keyof typeof STATES,
  store: { composedCards?: string[]; job?: JobView } = {},
): string {
  set.state = {
    projectId: "p-1",
    composedCards: store.composedCards ?? [],
    jobs: store.job ? { [id]: store.job } : {},
  };
  const card = cards.find((c) => c.id === id);
  if (!card) throw new Error(id);
  return renderToStaticMarkup(
    createElement(GenerationCard, {
      card: { ...card, ...STATES[state], renderSeed: 1 },
      master,
      understanding: neutralUnderstanding(["#E3C9A0"]),
      projectMode: true,
    } as unknown as Parameters<typeof GenerationCard>[0]),
  )
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll("<!-- -->", "");
}

const SAID = "This frame is set to Composed: make it on the board.";
const TAKES = [
  'data-testid="card-etsy.hero-generate"',
  'data-testid="card-etsy.hero-reroll"',
];
const offered = (markup: string) => TAKES.some((id) => markup.includes(id));

beforeEach(() => {
  set.state = {};
});

describe("a card of a frame set to Composed", () => {
  const composedCards = ["etsy.hero"];

  it("a composed card offers no take and links to its frame", () => {
    // Generate, Re-roll and Retry, by the state each shows in.
    for (const state of ["draft", "done", "error"] as const) {
      expect(offered(draw("etsy.hero", state)), state).toBe(true);
      const markup = draw("etsy.hero", state, { composedCards });
      expect(offered(markup), state).toBe(false);
      expect(markup, state).not.toMatch(/>(Generate|Re-roll|Retry)</);
      expect(markup.replace(/<[^>]+>/g, ""), state).toContain(SAID);
      // The frame it is, on the board.
      const link = markup.match(
        /<a\b[^>]*href="\/projects\/p-1\?destination=etsy&frame=hero(&chat=1)?"[^>]*>/,
      )?.[0];
      expect(link, state).toMatch(/data-testid="[^"]+"/);
    }
  });

  it("a last try that failed is still said, with no Retry", () => {
    const markup = draw("etsy.hero", "error", {
      composedCards,
      job: { status: "failed", attempt: 2, error: "OpenAI answered 503" },
    });
    expect(markup).toContain("Last try failed: OpenAI answered 503");
    expect(offered(markup)).toBe(false);
  });

  it("a card being made still says so", () => {
    for (const [job, words] of [
      [{ status: "queued", attempt: 0 }, "Queued…"],
      [{ status: "running", attempt: 1 }, "Generating…"],
      [{ status: "running", attempt: 2 }, "Retrying…"],
    ] as const) {
      const markup = draw("etsy.hero", "draft", { composedCards, job });
      expect(markup).toContain(words);
      expect(offered(markup)).toBe(false);
    }
    // Once it lands, the frame's next one is made on the board.
    expect(
      draw("etsy.hero", "done", {
        composedCards,
        job: { status: "done", attempt: 1 },
      }).replace(/<[^>]+>/g, ""),
    ).toContain(SAID);
  });

  it("another card is as before", () => {
    for (const state of ["draft", "done", "error"] as const) {
      const beside = draw("etsy.in-use", state, { composedCards });
      expect(beside).toBe(draw("etsy.in-use", state));
      expect(beside).not.toContain("set to Composed");
    }
  });
});
