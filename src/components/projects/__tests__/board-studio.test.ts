import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BatchEstimate } from "@/components/projects/generation-panel";
import {
  boardRows,
  ProjectBoard,
  takeableCardIds,
  waitingCardIds,
} from "@/components/projects/project-board";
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

// A dialog is a portal, which a static render leaves out: a test that reads
// one has it drawn in place, by its test id.
const dialogs = vi.hoisted(() => ({ inline: false }));
vi.mock("@/components/ui/confirm-dialog", async () => {
  const { createElement: h } = await import("react");
  type Props = { testId: string; title: unknown; children: unknown };
  return {
    ConfirmDialog: ({ testId, title, children }: Props) =>
      dialogs.inline
        ? h(
            "dialog",
            { "data-testid": testId },
            title as string,
            children as string,
          )
        : null,
  };
});
beforeEach(() => {
  dialogs.inline = false;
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

// Each scene's own price, as the page asks the queue for it.
const QUOTES = Object.fromEntries(
  cards.map((c) => [c.id, { typicalMicros: 60_000, maxMicros: 90_000 }]),
);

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
    quotes: QUOTES,
    mode: "live" as const,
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

  it("a waiting scene is generated from its own panel, at its own price", () => {
    const hero = panel(draw(), "etsy-hero");
    expect(hero).toContain('data-testid="slot-etsy-hero-generate"');
    expect(hero).toContain("Generate this scene");
    expect(hero).toContain("$0.06");
  });

  it("a scene over the month's limit says so instead of offering to spend", () => {
    const over = draw({ fits: () => false });
    const hero = panel(over, "etsy-hero");
    expect(hero).not.toContain('data-testid="slot-etsy-hero-generate"');
    expect(hero).toContain("over what is left of this month's limit");
    expect(panel(over, "etsy-in-use")).not.toContain(
      'data-testid="tune-etsy-in-use-take"',
    );
  });

  it("one scene's refusal stays its own", () => {
    const markup = draw({
      estimate: { refusal: "No key for this model." },
      quotes: { ...QUOTES, "etsy.hero": { refusal: "No key for this model." } },
    });
    const hero = panel(markup, "etsy-hero");
    expect(hero).not.toContain('data-testid="slot-etsy-hero-generate"');
    expect(hero).toContain("No key for this model.");
    const other = panel(markup, "etsy-detail");
    expect(other).toContain('data-testid="slot-etsy-detail-generate"');
    expect(other).not.toContain("No key for this model.");
    expect(panel(markup, "etsy-in-use")).toContain(
      'data-testid="tune-etsy-in-use-take"',
    );
  });

  it("a waiting scene says so in the strip, and another destination's to review is marked", () => {
    const markup = draw({
      place: { destination: "instagram", tab: "frames", frame: null },
    });
    expect(markup).toContain(", 1 to review</span>");
    const strip = markup.split('data-testid="strip-etsy-hero"')[1];
    expect(strip.slice(0, strip.indexOf("</button>"))).toMatch(/>Waiting</);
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

  it("in one column a frame's next step comes right after its name, before its settings", () => {
    const hero = panel(draw(), "etsy-hero");
    // The parts of the panel in the order a phone shows them: by the order
    // each takes, then as written. The box around them scrolls beside the
    // print, and is not there in one column.
    const parts = [
      ["name", "<header"],
      ["settings", 'data-testid="tune-etsy-hero'],
      ["foot", "<footer"],
    ].map(([part, mark], written) => {
      const found = hero.indexOf(mark);
      expect(found, part).toBeGreaterThan(-1);
      const before = hero.slice(0, hero.indexOf(">", found));
      const orders = [
        ...before.matchAll(/<(?:div|footer)[^>]*class="([^"]*)"/g),
      ]
        .map(([, classes]) => classes.match(/(?:^| )order-(\d)/)?.[1])
        .filter((order) => order !== undefined);
      return { part, written, order: Number(orders.at(-1) ?? 0) };
    });
    parts.sort((a, b) => a.order - b.order || a.written - b.written);
    expect(parts.map((p) => p.part)).toEqual(["name", "foot", "settings"]);
    expect(hero).toMatch(/<div class="contents studio:flex [^"]*overflow-y/);
    expect(hero).toMatch(/<footer class="[^"]*studio:order-none/);
  });

  it("asking Kiln about a frame keeps that frame beside the chat", () => {
    expect(panel(draw(), "etsy-hero")).toContain(
      "?destination=etsy&amp;frame=hero&amp;chat=1&amp;ask=etsy.hero",
    );
  });
});

describe("a batch with frames set to Composed", () => {
  type Realism = "composed" | "generated";
  // The project's plan with the frames named set to Composed, or all of them.
  const composedPlan = (frames: string[], project?: Realism) => ({
    ...plan,
    ...(project ? { realism: project } : {}),
    destinations: plan.destinations.map((d) => ({
      ...d,
      slots: d.slots.map((s) =>
        frames.includes(`${d.destinationId}.${s.key}`)
          ? { ...s, realism: "composed" as const }
          : s,
      ),
    })),
  });
  const board = {
    id: "p-1",
    name: "Hallway piece launch",
    type: "launch" as const,
    plan,
    master,
    cards,
  };
  const confirmation = (over: Record<string, unknown>) => {
    dialogs.inline = true;
    const markup = draw(over);
    const at = markup.indexOf('data-testid="generate-confirm"');
    return at < 0 ? null : markup.slice(at, markup.indexOf("</dialog>", at));
  };
  const ONE =
    "1 frame set to Composed is not in this batch: it is made on its own frame.";
  const TWO =
    "2 frames set to Composed are not in this batch: each is made on its own frame.";
  const LEFT_OUT = /set to Composed (is|are) not in this batch/;

  it("the confirmation counts the composed frames left out", () => {
    const one = confirmation({
      board: { ...board, plan: composedPlan(["etsy.lifestyle"]) },
    });
    expect(one).toContain(ONE);
    const two = confirmation({
      board: {
        ...board,
        plan: composedPlan(["etsy.lifestyle", "instagram.hook"]),
      },
    });
    expect(two).toContain(TWO);
    // A frame that has a take already is not one the batch would make.
    const taken = confirmation({
      board: {
        ...board,
        plan: composedPlan(["etsy.in-use", "etsy.lifestyle"]),
      },
    });
    expect(taken).toContain(ONE);
    // Said the same to a member.
    const member = confirmation({
      board: { ...board, plan: composedPlan(["etsy.lifestyle"]) },
      limit: { whose: "member", ask: "Ana" },
    });
    expect(member).toContain(ONE);
    const none = confirmation({ board });
    expect(none).not.toBeNull();
    expect(none).not.toMatch(LEFT_OUT);
  });

  it("the scenes a batch asks for leave the composed ones out", () => {
    const composed = boardRows(
      { ...board, plan: composedPlan(["etsy.hero"], undefined) },
      {},
    );
    const before = boardRows(board, {});
    expect(waitingCardIds(before)).toContain("etsy.hero");
    expect(waitingCardIds(composed)).toEqual(
      waitingCardIds(before).filter((id) => id !== "etsy.hero"),
    );
    // Nor is a drawn take of theirs priced.
    expect(takeableCardIds(before)).toContain("etsy.hero");
    expect(takeableCardIds(composed)).toEqual(
      takeableCardIds(before).filter((id) => id !== "etsy.hero"),
    );
  });

  it("with only composed frames waiting there is no batch to confirm", () => {
    const only = {
      ...board,
      plan: {
        ...composedPlan([], "composed"),
        destinations: plan.destinations.map((d) => ({
          ...d,
          slots: d.slots.map((s) =>
            s.fill === "scene" && ["detail", "gift"].includes(s.key)
              ? { ...s, off: true }
              : s,
          ),
        })),
      },
    };
    // The page asks for no estimate then: nothing waits for a batch.
    expect(waitingCardIds(boardRows(only, {}))).toEqual([]);
    dialogs.inline = true;
    const markup = draw({ board: only, estimate: null });
    expect(markup).not.toContain('data-testid="generate-open"');
    expect(markup).not.toContain('data-testid="generate-confirm"');
    expect(markup).not.toMatch(LEFT_OUT);
    // Each frame's own panel leads.
    expect(panel(markup, "etsy-hero")).toMatch(
      /data-testid="composed-etsy-hero-[a-z]+"/,
    );
  });
});
