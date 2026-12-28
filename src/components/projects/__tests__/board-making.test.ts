import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { standing } from "@/components/projects/export-panel";
import { boardRows, ProjectBoard } from "@/components/projects/project-board";
import { SlotStateBadge } from "@/components/projects/slot-state-badge";
import { RenderCanvas } from "@/components/studio/render-canvas";
import type { MasterAsset } from "@/domain/master-asset";
import { ProjectPlan, planProject } from "@/domain/plan";
import { Product } from "@/domain/product";
import { TakeCheck } from "@/domain/qc";
import type { JobView } from "@/domain/queue";
import { IN_PROGRESS } from "@/lib/frame-words";
import { makingOf, nextShown, type Shown } from "@/lib/making";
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

// The same plan with its in-use frame set to Composed.
const composedPlan = ProjectPlan.parse({
  ...plan,
  destinations: plan.destinations.map((d) => ({
    ...d,
    slots: d.slots.map((s) =>
      s.key === "in-use" ? { ...s, realism: "composed" } : s,
    ),
  })),
});
type Job = Pick<JobView, "status" | "attempt"> &
  Partial<Pick<JobView, "error">>;
type Mounts = Record<string, "waiting" | "running" | "failed">;

const PASSED = TakeCheck.parse({
  status: "passed",
  checkedAt: "2026-12-23T00:00:00Z",
});

function draw(job?: Job, check?: TakeCheck): string {
  return drawn(plan, job ? { "etsy.in-use": job } : {}, {}, check);
}

function drawn(
  plan: ProjectPlan,
  jobs: Record<string, Job>,
  mounts: Mounts = {},
  check: TakeCheck = PASSED,
): string {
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
    jobs,
    generation: {
      version: "v",
      batch: null,
      mounts,
      active: Object.keys(jobs).length > 0,
    },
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
    mocks: [],
    ownPrompts: [],
    listingPrice: null,
    searchSources: {},
    today: "2026-12-23",
    shop: null,
    cost: null,
    checks: { "etsy.in-use": check },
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

  it("keeps still while a second try waits its turn", () => {
    const markup = draw({ status: "queued", attempt: 1 });
    expect(print(markup)).toContain('data-making="waiting"');
    expect(print(markup)).toContain(">Retrying<");
  });

  it("says a failed try failed, over the take before it", () => {
    const markup = draw({ status: "failed", attempt: 2 });
    expect(print(markup)).not.toContain("data-making");
    expect(print(markup)).toContain(TAKE);
    expect(print(markup)).toContain(">Last take failed<");
    expect(said(markup)).toMatch(/: Last take failed, showing the one before$/);
  });

  // Under the print, in one column, the panel reads: what it is and how it
  // stands, its buttons, then all that is in the part marked order-2.
  const settings = (markup: string) => {
    const panel = markup.slice(
      markup.indexOf('data-testid="slot-etsy-in-use"'),
    );
    const from = panel.indexOf("order-2");
    expect(from).toBeGreaterThan(-1);
    return panel.slice(from, panel.indexOf("<footer"));
  };

  it("says why it failed once, before the button that pays for another", () => {
    const error = "The provider timed out.";
    const markup = draw({ status: "failed", attempt: 2, error });
    expect(markup).toContain(`Last take failed: ${error}`);
    expect(markup.split(error)).toHaveLength(2);
    expect(settings(markup)).not.toContain(error);
  });

  it("what a check found wrong stands before Approve, and a passed one with the rest", () => {
    const failed = TakeCheck.parse({
      ...PASSED,
      status: "failed",
      problems: ["A letter is missing."],
    });
    const chip = 'data-testid="slot-check-etsy.in-use"';
    expect(settings(draw())).toContain(chip);
    expect(draw(undefined, failed)).toContain(chip);
    expect(settings(draw(undefined, failed))).not.toContain(chip);
  });

  it("a stopped try leaves the take as it was", () => {
    const markup = draw({ status: "canceled", attempt: 1 });
    expect(print(markup)).not.toContain("Last take failed");
    expect(said(markup)).toMatch(/: To review$/);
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

// A composed frame has no take of the model's in the queue: its setting, then
// the mount Kiln makes of it, are what is being made.
describe("a composed frame being made, on its print", () => {
  const SETTING = "setting:etsy.in-use";
  const FRAME = "etsy.in-use";
  const board = (from: ProjectPlan) =>
    ({
      id: "p-1",
      name: "Hallway piece launch",
      type: "launch",
      plan: from,
      master,
      cards,
    }) as unknown as Parameters<typeof boardRows>[0];
  const landed: Record<string, Job> = {
    [SETTING]: { status: "done", attempt: 1 },
  };

  it.each([
    [
      "its setting queued",
      { [SETTING]: { status: "queued", attempt: 0 } },
      {},
      "waiting",
      "Queued",
    ],
    [
      "its setting running",
      { [SETTING]: { status: "running", attempt: 1 } },
      {},
      "running",
      "Generating",
    ],
    [
      "its setting's second try waiting",
      { [SETTING]: { status: "queued", attempt: 1 } },
      {},
      "waiting",
      "Retrying",
    ],
    [
      "its mount waiting its turn",
      landed,
      { [FRAME]: "waiting" },
      "waiting",
      "Queued",
    ],
    [
      "its mount running",
      landed,
      { [FRAME]: "running" },
      "running",
      "Mounting",
    ],
  ] as [string, Record<string, Job>, Mounts, string, string][])(
    "%s: the take it has, how it moves, and its word, on the print and in the strip",
    (_what, jobs, mounts, making, word) => {
      const markup = drawn(composedPlan, jobs, mounts);
      expect(print(markup)).toContain(`data-making="${making}"`);
      expect(print(markup)).toContain(TAKE);
      expect(print(markup)).toContain(`>${word}<`);
      expect(thumb(markup)).toContain(`data-making="${making}"`);
      expect(thumb(markup)).toContain(word);
      expect(said(markup)).toMatch(new RegExp(`: ${word}$`));
      // Its foot does not speak of a take of the model's in the queue.
      expect(markup).not.toContain(IN_PROGRESS);

      const [{ slots }] = boardRows(board(composedPlan), jobs, mounts);
      expect(standing(slots)).toMatchObject({ generating: 1, toReview: 0 });
    },
  );

  it("its foot speaks of a take in the queue only for a take of its own", () => {
    expect(
      drawn(composedPlan, { [FRAME]: { status: "running", attempt: 1 } }),
    ).toContain(IN_PROGRESS);
  });

  it("its setting landed with no mount on its way, it is left as it is", () => {
    for (const mounts of [{}, { [FRAME]: "failed" }] as Mounts[]) {
      const markup = drawn(composedPlan, landed, mounts);
      expect(markup).not.toContain("data-making");
      expect(said(markup)).toMatch(/: To review$/);
      const [{ slots }] = boardRows(board(composedPlan), landed, mounts);
      expect(standing(slots)).toMatchObject({ generating: 0, toReview: 1 });
    }
  });

  it("while its scene is made, an older take's failure is not said", () => {
    const failed = {
      status: "failed" as const,
      attempt: 2,
      error: "The provider timed out.",
    };
    const making = { [SETTING]: { status: "running" as const, attempt: 1 } };
    expect(drawn(composedPlan, { [FRAME]: failed })).toContain(failed.error);
    expect(drawn(composedPlan, { [FRAME]: failed, ...making })).not.toContain(
      failed.error,
    );
  });

  it("a frame the model draws is not made by its setting", () => {
    expect(
      drawn(plan, { [SETTING]: { status: "running", attempt: 1 } }),
    ).not.toContain("data-making");
  });

  it("the badge names a mount under way", () => {
    expect(
      renderToStaticMarkup(
        createElement(SlotStateBadge, {
          view: { state: "mounting", failed: false, inBatch: true },
        }),
      ),
    ).toContain(">mounting<");
  });
});

describe("a take landing", () => {
  const running: Shown = {
    take: "/a.png",
    making: "running",
    word: "Generating",
    landed: false,
  };

  it("holds the old take, still blurred, until the new one has loaded", () => {
    const next = nextShown(running, { take: "/b.png", making: null });
    expect(next).toEqual({ shown: running, arriving: true });
  });

  it("holds a first take the same way", () => {
    const first = { ...running, take: undefined };
    const next = nextShown(first, { take: "/b.png", making: null });
    expect(next).toEqual({ shown: first, arriving: true });
  });

  it("clears at once when no new take came: a failed or stopped try", () => {
    const next = nextShown(running, { take: "/a.png", making: null });
    expect(next.arriving).toBe(false);
    expect(next.shown).toMatchObject({ making: null, landed: false });
  });

  it("settles: what is already shown changes nothing", () => {
    const landed: Shown = { take: "/b.png", making: null, landed: true };
    const next = nextShown(landed, { take: "/b.png", making: null });
    expect(next.shown).toBe(landed);
  });

  it("a frame in no queue is never shown as being made", () => {
    expect(makingOf({ state: "queued", failed: false })).toBeNull();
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
    expect(css.slice(at)).toMatch(/transition:/);
  });
});
