import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectBoard } from "@/components/projects/project-board";
import type { MasterAsset } from "@/domain/master-asset";
import type { MountWarning } from "@/domain/mount";
import { planProject } from "@/domain/plan";
import { Product } from "@/domain/product";
import type { SceneMarker } from "@/domain/scene-marker";
import { mountSection } from "@/lib/mount-words";
import { slotCards } from "@/lib/project-start";
import { CATALOG } from "@/lib/recipes";
import { type SettingState, settingPanel } from "@/lib/setting-words";

// A mounted take on the board: in place of the letter check, a note says how
// it was made. The board drawn whole, as the page hands it its props.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/projects/p-1",
  useSearchParams: () => new URLSearchParams(),
}));

// A closed popover is not in the markup: the setting's panel is drawn in
// place, as slot-setting.test.ts draws it alone.
vi.mock("@/components/projects/slot-setting", async (original) => {
  const real =
    await original<typeof import("@/components/projects/slot-setting")>();
  return { ...real, SlotSetting: real.SettingPanel };
});
// What the parts of a panel share is set by a click: here, by the test.
const shared = vi.hoisted(() => ({ overtaken: false }));
vi.mock("@/components/projects/slot-panel-state", async (original) => ({
  ...(await original<object>()),
  useSlotPanel: () => ({
    settingOpen: false,
    settingFrom: null,
    openSetting: () => {},
    overtaken: shared.overtaken,
    setOvertaken: () => {},
  }),
}));
// The model picker's list is a popover too: what it is priced at, by card.
const picked = vi.hoisted(() => ({
  frames: {} as Record<string, { aspect?: string; size?: string } | undefined>,
}));
vi.mock("@/components/projects/slot-model", () => ({
  SlotModel: (props: { cardId: string; frame?: { size?: string } }) => {
    picked.frames[props.cardId] = props.frame;
    return null;
  },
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

describe("a mounted take on the board", { timeout: 30_000 }, () => {
  it("a composed take shows its note and no Check button; a made take keeps its check", () => {
    const markup = draw();
    expect(markup).toContain("composed · your photo on a GPT Image 2 setting");
    expect(markup).not.toContain('data-testid="slot-check-again-etsy.hero"');
    expect(markup).not.toContain('data-testid="slot-check-etsy.hero"');
    expect(markup).toContain('data-testid="slot-check-again-etsy.in-use"');
    expect(markup.match(/composed · your photo on a/g)).toHaveLength(1);
  });
});

// The hero of a project, whole: its panel in each state the board can hand it.
// Each is a board drawn whole: slow on a busy machine.
describe("a frame set to Composed on the board", { timeout: 30_000 }, () => {
  type Realism = "composed" | "generated";
  const GPT = {
    provider: "openai" as const,
    model: "gpt-image-2",
    quality: "medium" as const,
  };
  const PRICE = { typical: 0.117, max: 0.127 };
  const SETTING = "https://storage.test/settings/hero.png";
  const marker = {
    v: 1,
    finder: "colour-1",
    status: "found",
    asked: {
      colour: "#ff00ff",
      colourName: "magenta",
      size: { w: 5, h: 3, d: 0.25, unit: "in" },
      shape: "rounded rectangle",
      view: "front",
      camera: "eye",
      distance: "medium",
      place: "beside a front door",
    },
    scene: { width: 2048, height: 2048 },
    found: {
      box: { x: 600, y: 700, w: 412, h: 248 },
      corners: {
        tl: [600, 700],
        tr: [1011, 700],
        br: [1011, 947],
        bl: [600, 947],
      },
      areaPx: 102_176,
      fill: 1,
      maskUrl: "https://storage.test/masks/hero.png",
      pxPerUnit: 82.4,
      aspect: { asked: 5 / 3, seen: 412 / 248 },
    },
    others: 0,
    checkedAt: "2026-12-12T10:00:00.000Z",
  } as unknown as SceneMarker;

  // The hero's setting as frameSettings hands it over.
  const settingOf = (over: {
    state?: SettingState;
    cutout?: "off" | "none" | "queued" | "running" | "done" | "failed";
    mounted?: boolean;
    take?: "none" | "take" | "approved";
    price?: { typical: number; max: number } | null;
    blocked?: string | null;
    owner?: boolean;
    failure?: string | null;
    // The setting's own cautions, and the mount's.
    cameraAbove?: boolean;
    nextAbove?: boolean;
    oneK?: boolean;
    warnings?: MountWarning[];
    photo?: boolean;
  }) => {
    const { state = "none", mounted = false, photo = true } = over;
    const cutout = over.cutout ?? "done";
    const failure = over.failure ?? null;
    const reason = cutout === "failed" ? "timeout" : null;
    const view = settingPanel({
      state,
      marker: state === "found" ? marker : null,
      url: state === "found" ? SETTING : null,
      failure,
      blocked: over.blocked ?? null,
      size: "5 x 3 x 0.25 in",
      place: null,
      owner: over.owner ?? true,
      price: over.price === undefined ? PRICE : over.price,
      photo,
      cameraAbove: over.cameraAbove,
      nextAbove: over.nextAbove,
      oneK: over.oneK,
    });
    return {
      ...view,
      cutout: photo ? { state: cutout, reason } : null,
      failure,
      mount: mountSection({
        photo,
        setting: state,
        size: "5 x 3 x 0.25 in",
        productHref: "/products/pkg:PL-01",
        cutout: { state: cutout, reason },
        refusal: null,
        frameBusy: false,
        take: over.take ?? "none",
        mounted,
        last: mounted
          ? {
              choices: {
                nudge: { dx: 0, dy: 0, size: 0 },
                front: "nothing",
                light: "matched",
              },
              warnings: over.warnings ?? [],
            }
          : null,
        fill: 1,
      }),
      mountedTake: null,
    };
  };

  const OWNER = {
    whose: "studio" as const,
    spentMicros: 0,
    reservedMicros: 0,
    capMicros: 10_000_000,
  };
  const TAKE = "https://storage.test/cards/hero.png";
  const DRAWN_PRODUCT = Product.parse({
    ...product,
    source: { kind: "vector", svgUrl: "https://storage.test/piece.svg" },
  });
  function hero(
    input: {
      realism?: Realism | null;
      take?: string;
      approved?: boolean;
      off?: boolean;
      job?: Record<string, unknown>;
      setting?: Parameters<typeof settingOf>[0];
      // Other frames of the same board, by slot key.
      beside?: Record<
        string,
        {
          realism: Realism | null;
          setting: Parameters<typeof settingOf>[0];
        }
      >;
    } = {},
    over: Record<string, unknown> = {},
  ): {
    panel: string;
    // The panel above its footer, the setting's own panel with it.
    body: string;
    footer: string;
    other: (key: string) => string;
  } {
    const realism = input.realism === undefined ? "composed" : input.realism;
    const drawn = {
      ...board,
      plan: {
        ...plan,
        destinations: plan.destinations.map((d) => ({
          ...d,
          slots: d.slots.map((s) =>
            s.key === "hero"
              ? {
                  ...s,
                  ...(realism ? { realism } : {}),
                  ...(input.approved ? { approvedOutput: input.take } : {}),
                  ...(input.off ? { off: true } : {}),
                }
              : input.beside?.[s.key]?.realism
                ? { ...s, realism: input.beside[s.key].realism }
                : s,
          ),
        })),
      },
      cards: slotCards(plan, master, product).map((card) =>
        card.id === "etsy.hero"
          ? {
              ...card,
              model: { ...card.model, ...GPT },
              ...(input.take
                ? { outputs: [input.take], status: "done" as const }
                : {}),
            }
          : card,
      ),
    };
    const props = {
      projectId: "p-1",
      board: drawn,
      product,
      jobs: input.job ? { "etsy.hero": input.job } : {},
      generation: { version: "v", batch: null, active: false },
      limit: OWNER,
      estimate: null,
      quotes: Object.fromEntries(
        drawn.cards.map((c) => [
          c.id,
          { typicalMicros: 60_000, maxMicros: 90_000 },
        ]),
      ),
      mode: "live" as const,
      brand: null,
      notes: [
        { provider: "openai", keyPresent: true, lastError: null },
        { provider: "google", keyPresent: true, lastError: null },
      ],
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
      prompts: {
        "etsy.hero": {
          prompt: "PROMPT the drawn take sends",
          negative: "NEGATIVE the drawn take sends",
          images: 0,
        },
      },
      settings: {
        "etsy.hero": settingOf(input.setting ?? {}),
        ...Object.fromEntries(
          Object.entries(input.beside ?? {}).map(([key, frame]) => [
            `etsy.${key}`,
            settingOf(frame.setting),
          ]),
        ),
      },
      ...over,
    };
    const markup = renderToStaticMarkup(
      createElement(
        ProjectBoard,
        props as unknown as Parameters<typeof ProjectBoard>[0],
      ),
    )
      .replaceAll("&#x27;", "'")
      .replaceAll("&quot;", '"')
      .replaceAll("<!-- -->", "");
    const panelOf = (key: string) => {
      const at = markup.search(
        new RegExp(
          `<section aria-label="[^"]*" data-testid="slot-etsy-${key}"`,
        ),
      );
      if (at < 0) throw new Error(`no ${key} panel`);
      return markup.slice(at, markup.indexOf("</footer>", at));
    };
    const panel = panelOf("hero");
    return {
      panel,
      body: panel.slice(0, panel.lastIndexOf("<footer")),
      footer: panel.slice(panel.lastIndexOf("<footer")),
      other: panelOf,
    };
  }
  const has = (markup: string, testId: string) =>
    markup.includes(`data-testid="${testId}"`);
  const times = (markup: string, words: string) =>
    markup.split(words).length - 1;
  const step = (footer: string) =>
    [...footer.matchAll(/data-testid="composed-etsy-hero-([a-z]+)"/g)]
      .map((m) => m[1])
      .filter((id) => id !== "status" && id !== "alert");

  const tagOf = (markup: string, testId: string) => {
    const tag = markup.match(
      new RegExp(`<[a-z]+\\b[^>]*data-testid="${testId}"[^>]*>`),
    )?.[0];
    if (!tag) throw new Error(`no ${testId}`);
    return tag;
  };
  // The classes of the paragraph these words are in.
  const toneOf = (markup: string, words: string) => {
    const at = markup.indexOf(words);
    if (at < 0) throw new Error(`not said: ${words}`);
    const open = markup.slice(markup.lastIndexOf("<p", at), at);
    return (open.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
  };
  // Every live region, with what it says, in the page's order.
  const liveRegions = (markup: string) => {
    const open: { name: string; region: { tag: string; text: string } }[] = [];
    const regions: { tag: string; text: string }[] = [];
    for (const [tag, close, name, words] of markup.matchAll(
      /<(\/?)([a-z][a-z0-9]*)\b[^>]*>|([^<]+)/gi,
    )) {
      if (words !== undefined) {
        for (const { region } of open) region.text += words;
      } else if (close) {
        while (open.length > 0 && open.pop()?.name !== name) {}
      } else if (!/^(img|input|br|hr)$/.test(name)) {
        const region = { tag, text: "" };
        open.push({ name, region });
        if (/aria-live="polite"/.test(tag)) regions.push(region);
      }
    }
    return regions;
  };
  const HIDDEN =
    /class="[^"]*(?<![\w-])(hidden|empty:hidden|invisible)(?![\w-])/;
  const NEXT_TAKE = "This is for the next take.";
  const COMPOSED_TAKE = { composed: { "etsy.hero": "GPT Image 2" } };
  const PAGE = `/products/pkg:PL-01?back=${encodeURIComponent("/projects/p-1?destination=etsy&frame=hero")}`;

  const DRAWN = [
    "slot-etsy-hero-generate",
    "tune-etsy-hero-take",
    "tune-etsy-hero-test-take",
  ];
  const TESTED = {
    take: TAKE,
    job: { status: "done", attempt: 1, test: true },
  };

  beforeEach(() => {
    picked.frames = {};
    shared.overtaken = false;
  });

  it("a composed frame shows none of the drawn take's buttons", () => {
    for (const [name, state] of [
      ["waiting", {}],
      ["to review", { take: TAKE }],
      ["a test take", TESTED],
      ["failed", { job: { status: "failed", attempt: 1, error: "It broke." } }],
    ] as const) {
      const { panel } = hero(state);
      for (const id of DRAWN)
        expect(has(panel, id), `${name}: ${id}`).toBe(false);
      expect(panel, name).not.toMatch(
        /Generate this scene|Take it again|Make the full take|Test take/,
      );
      // The same frame, drawn by the model, still has them.
      const drawn = hero({ ...state, realism: null }).panel;
      expect(
        DRAWN.some((id) => has(drawn, id)),
        name,
      ).toBe(true);
    }
  });

  it("its footer leads to one step at a time", () => {
    const at = (setting: Parameters<typeof settingOf>[0], take?: string) =>
      step(hero({ setting, ...(take ? { take } : {}) }).footer);
    expect(at({ cutout: "none" })).toEqual(["product"]);
    expect(at({ cutout: "running" })).toEqual(["product"]);
    expect(at({ cutout: "off" })).toEqual([]);
    expect(at({})).toEqual(["make"]);
    expect(at({ state: "running" })).toEqual([]);
    expect(at({ state: "found" })).toEqual(["mount"]);
    expect(at({ state: "found", take: "take" }, TAKE)).toEqual(["mount"]);

    const make = hero().footer;
    expect(make).toContain(
      "Kiln makes the empty scene first. Laying your photo on it after is free.",
    );
    expect(make).toContain("0.12");
  });

  it("the way to the product comes back to the frame, and lands on the cut-out when that is what it needs", () => {
    for (const cutout of ["none", "queued", "running", "failed"] as const) {
      expect(
        tagOf(
          hero({ setting: { cutout } }).footer,
          "composed-etsy-hero-product",
        ),
        cutout,
      ).toContain(`href="${PAGE}#cutout"`);
    }
    // A product with no photo needs the form, from its top.
    expect(
      tagOf(
        hero({ setting: { photo: false } }, { product: DRAWN_PRODUCT }).footer,
        "composed-etsy-hero-product",
      ),
    ).toContain(`href="${PAGE}"`);
  });

  it("a product with no photo is said once, under the dial; the footer keeps the way out", () => {
    const { panel, footer } = hero(
      { setting: { photo: false } },
      { product: DRAWN_PRODUCT },
    );
    const reason =
      "Composed needs a product made from a photo; this one has none.";
    expect(times(panel, reason)).toBe(1);
    expect(footer).not.toContain(reason);
    expect(footer).toContain(
      "Set this frame to Generated, or add a photo on the product's page.",
    );
  });

  it("the step a frame turns to lands in a region that was there before", () => {
    for (const realism of ["generated", null] as const) {
      const { footer } = hero({ realism });
      const region = liveRegions(footer).find((r) =>
        r.tag.includes('data-testid="composed-etsy-hero-status"'),
      );
      expect(region?.text, String(realism)).toBe("");
      expect(region?.tag).not.toMatch(HIDDEN);
      // And nothing else of the step.
      expect(step(footer)).toEqual([]);
    }
    const turned = liveRegions(hero().footer).find((r) =>
      r.tag.includes('data-testid="composed-etsy-hero-status"'),
    );
    expect(turned?.text).toContain(
      "Kiln makes the empty scene first. Laying your photo on it after is free.",
    );
  });

  it("what a test take is changes inside a region that was there before", () => {
    for (const [realism, words] of [
      ["composed", "It cannot be approved."],
      [null, "Make the full take to approve it."],
    ] as const) {
      const before = liveRegions(hero({ realism, take: TAKE }).panel);
      const after = liveRegions(hero({ realism, ...TESTED }).panel);
      const region = after.find((r) => r.text.includes(words));
      if (!region) throw new Error(`in no live region: ${words}`);
      expect(region.tag).not.toMatch(HIDDEN);
      expect(after).toHaveLength(before.length);
      expect(before[after.indexOf(region)].text).not.toContain("A test take");
    }
  });

  it("before a setting is paid for, the footer says what may be wrong with it", () => {
    const CAMERA =
      "Seen from above, your front photo may not sit right in this setting; set the camera to eye level.";
    const ONE_K =
      "This model makes the setting at 1K; your product will be sharper on a 2K model.";
    const cautions = { nextAbove: true, oneK: true };
    for (const setting of [
      cautions,
      { ...cautions, state: "missing" as const },
      { ...cautions, state: "failed" as const },
      { ...cautions, state: "canceled" as const },
      {
        ...cautions,
        state: "found" as const,
        mounted: true,
        take: "take" as const,
      },
    ]) {
      const { footer } = hero({
        setting,
        ...("mounted" in setting ? { take: MOUNTED } : {}),
      });
      expect(has(footer, "composed-etsy-hero-make")).toBe(true);
      expect(footer).toContain(CAMERA);
      expect(footer).toContain(ONE_K);
    }
    // Not when it has nothing to say (the camera was turned since the setting
    // was asked for), nor beside a step that makes none.
    for (const setting of [
      {},
      { cameraAbove: true, state: "missing" as const },
      { ...cautions, state: "found" as const },
      { ...cautions, state: "unchecked" as const },
      { ...cautions, cutout: "none" as const },
    ]) {
      const { footer } = hero({ setting });
      expect(footer).not.toContain(CAMERA);
      expect(footer).not.toContain(ONE_K);
    }
  });

  it("a failure reads as one", () => {
    const failed = hero({
      setting: { state: "failed", failure: "OpenAI answered 503." },
    }).footer;
    expect(toneOf(failed, "The setting failed.")).toContain("text-fail");
    expect(toneOf(failed, "OpenAI answered 503.")).toContain("text-fail");
    expect(
      toneOf(
        hero({ setting: { cutout: "failed" } }).footer,
        "Kiln could not cut out your product's photo: it took longer than two minutes.",
      ),
    ).toContain("text-fail");
    // What only asks for a step does not.
    expect(
      toneOf(hero().footer, "Kiln makes the empty scene first."),
    ).not.toContain("text-fail");
    expect(
      toneOf(
        hero({ setting: { cutout: "none" } }).footer,
        "Cut out your product's photo first",
      ),
    ).not.toContain("text-fail");
  });

  it("a drawn take refused by a plan that changed is said by what the frame is now", () => {
    const region = "slot-etsy-hero-overtaken";
    const said = (footer: string) => {
      const at = footer.indexOf(tagOf(footer, region));
      return footer
        .slice(at, footer.indexOf("</p>", at))
        .replace(/<[^>]+>/g, "");
    };
    const COMPOSED = "This frame is set to Composed now, so no take was made.";
    const OFF = "This frame is switched off now, so no take was made.";
    // The region is there before the board catches up, with nothing in it.
    for (const input of [
      { realism: "generated" as const },
      {},
      { off: true },
    ]) {
      expect(said(hero(input).footer)).toBe("");
    }
    shared.overtaken = true;
    expect(said(hero({ realism: "generated" }).footer)).toBe("");
    expect(said(hero().footer)).toBe(COMPOSED);
    // Even with no step left to say: the other tab approved its take too.
    expect(said(hero({ take: MOUNTED, approved: true }).footer)).toBe(COMPOSED);
    for (const realism of ["composed", "generated"] as const) {
      expect(said(hero({ realism, off: true }).footer)).toBe(OFF);
    }
  });

  it("a setting ready to mount leads, before the approval of the take it replaces", () => {
    const { footer } = hero({
      take: TAKE,
      setting: { state: "found", take: "take" },
    });
    expect(footer).toContain(
      "Your setting is ready. Kiln lays your own photo on it at its real size, matches the light and adds a contact shadow. Free.",
    );
    expect(footer).toContain("It replaces this frame's take.");
    const mount = tagOf(footer, "composed-etsy-hero-mount");
    const approve = tagOf(footer, "slot-etsy-hero-approve");
    expect(footer.indexOf(mount)).toBeLessThan(footer.indexOf(approve));
    expect(mount).toContain('data-variant="default"');
    expect(approve).toContain('data-variant="outline"');
    // In any other state the approval leads.
    const make = hero({ take: TAKE }).footer;
    expect(tagOf(make, "slot-etsy-hero-approve")).toContain(
      'data-variant="default"',
    );
    expect(tagOf(make, "composed-etsy-hero-make")).toContain(
      'data-variant="outline"',
    );
  });

  it("a mounted take says what may be wrong with it, and can be moved for free", () => {
    const setting = {
      state: "found" as const,
      mounted: true,
      take: "take" as const,
      warnings: ["small-at-1k", "magenta-shows"] as MountWarning[],
    };
    const { footer } = hero({ take: MOUNTED, setting });
    for (const words of [
      "This setting is 1K and your product fills less than a quarter of it; a 2K setting keeps it sharper.",
      "Magenta shows around your product here. Move it back over the marker, or make another setting.",
    ]) {
      expect(toneOf(footer, words)).toContain("text-prov-brand");
    }
    const adjust = tagOf(footer, "composed-etsy-hero-adjust");
    expect(adjust.startsWith("<button")).toBe(true);
    expect(adjust).toContain('data-variant="outline"');
    const at = footer.indexOf(adjust);
    const words = footer.slice(at, footer.indexOf("</button>", at));
    expect(words).toContain("Move, resize or relight");
    expect(words).not.toContain("$");
    // Free: it stays when another setting cannot be paid for.
    expect(
      step(hero({ take: MOUNTED, setting }, { fits: () => false }).footer),
    ).toEqual(["adjust"]);
    // Nothing is mounted: nothing to move.
    expect(
      has(
        hero({ setting: { state: "found" } }).footer,
        "composed-etsy-hero-adjust",
      ),
    ).toBe(false);
  });

  it("the choice is for the next take only when the one on show was made the other way", () => {
    const said = (
      realism: Realism | null,
      take: string,
      over: Record<string, unknown> = {},
      approved = false,
    ) => hero({ realism, take, approved }, over).panel.includes(NEXT_TAKE);
    for (const approved of [false, true]) {
      expect(said("composed", MOUNTED, COMPOSED_TAKE, approved)).toBe(false);
      expect(said("composed", TAKE, {}, approved)).toBe(true);
      expect(said(null, TAKE, {}, approved)).toBe(false);
      expect(said(null, MOUNTED, COMPOSED_TAKE, approved)).toBe(true);
    }
  });

  it("the setting's panel held before the cut-out says the footer's sentence", () => {
    for (const [cutout, words] of [
      [
        "none",
        "Cut out your product's photo first, on its page; it is free. Then Kiln makes the scene, at a price you see first.",
      ],
      [
        "running",
        "Your product's photo is being cut out. Come back when it is done.",
      ],
      [
        "failed",
        "Kiln could not cut out your product's photo: it took longer than two minutes. Try again; if it happens again, this Kiln may be short of memory.",
      ],
      ["off", "Set this frame to Generated to make it now."],
    ] as const) {
      const { body, footer } = hero({ setting: { cutout } });
      const plain = (markup: string) =>
        markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      expect(plain(footer), cutout).toContain(words);
      expect(plain(body), cutout).toContain(words);
    }
  });

  it("beside a free step, the setting's panel says why another setting cannot be paid for", () => {
    const setting = { state: "found" as const };
    const member = { limit: { whose: "member", ask: "Ana" } };
    for (const [name, given, over, words] of [
      [
        "the month, the owner",
        setting,
        { fits: () => false },
        "It could cost up to $0.13, over what is left of this month's limit. A cheaper model may fit.",
      ],
      [
        "the month, a member",
        { ...setting, owner: false },
        { fits: () => false, ...member },
        "Over this month's limit: ask Ana.",
      ],
      [
        "a retired model",
        { ...setting, price: null },
        {},
        "This frame's model cannot make a setting now; pick another under Model.",
      ],
      [
        "no key",
        { ...setting, blocked: "OpenAI has no key." },
        {
          notes: [
            { provider: "openai", keyPresent: false, lastError: null },
            { provider: "google", keyPresent: false, lastError: null },
          ],
        },
        "OpenAI has no key",
      ],
    ] as const) {
      const { body, footer } = hero({ setting: given }, over);
      expect(step(footer), name).toEqual(["mount"]);
      expect(has(body, "setting-etsy-hero-make"), name).toBe(false);
      expect(body, name).toContain(words);
      // The free step itself is not refused.
      expect(footer, name).not.toContain(words);
    }
    // A frame the model draws is sold its setting as before.
    const drawn = hero({ realism: null, setting }, { fits: () => false }).body;
    expect(has(drawn, "setting-etsy-hero-make")).toBe(true);
  });

  it("a mounted take to review shows Approve first", () => {
    const { footer } = hero({
      take: MOUNTED,
      setting: { state: "found", mounted: true, take: "take" },
    });
    expect(footer).toContain(
      "Your product is mounted: it is this frame's take now.",
    );
    const approve = footer.indexOf('data-testid="slot-etsy-hero-approve"');
    const again = footer.indexOf('data-testid="composed-etsy-hero-make"');
    expect(approve).toBeGreaterThan(-1);
    expect(again).toBeGreaterThan(approve);
    expect(footer).toContain("Make another setting");
  });

  it("a drawn take still to review keeps its approval beside the step", () => {
    const { footer } = hero({ take: TAKE });
    expect(has(footer, "slot-etsy-hero-approve")).toBe(true);
    expect(step(footer)).toEqual(["make"]);
  });

  it("an approved composed frame offers no step", () => {
    const { panel, footer } = hero({
      take: MOUNTED,
      approved: true,
      setting: { state: "found", mounted: true, take: "approved" },
    });
    expect(footer).toContain("Undo approval");
    expect(step(footer)).toEqual([]);
    for (const id of DRAWN) expect(has(panel, id), id).toBe(false);
    // The dial can still be turned, for the next take.
    expect(has(panel, "realism-etsy-hero")).toBe(true);
  });

  it("a test take on a composed frame says it cannot be approved, and names no button it lacks", () => {
    const composed = hero(TESTED);
    expect(composed.panel).toContain(
      "A test take, at low quality. It cannot be approved.",
    );
    expect(composed.panel).not.toContain("Make the full take");
    expect(has(composed.footer, "slot-etsy-hero-approve")).toBe(false);
    expect(hero({ ...TESTED, realism: null }).panel).toContain(
      "A test take, at low quality. Make the full take to approve it.",
    );
  });

  it("a take being made, or a missing reference photo, is said once, with no step", () => {
    const busy = hero({ job: { status: "running", attempt: 1 } }).footer;
    expect(times(busy, "In progress. You can leave this page.")).toBe(1);
    expect(step(busy)).toEqual([]);
    const bare = hero({}, { board: { ...board, master: null, cards: [] } });
    expect(times(bare.footer, "It needs one photo of the product first.")).toBe(
      1,
    );
    expect(has(bare.footer, "slot-etsy-hero-reference-upload")).toBe(true);
    // Whatever the plan says, nothing of a composed frame is offered yet.
    const raw = {
      ...plan,
      realism: "composed" as const,
    };
    const composedBare = hero(
      {},
      { board: { ...board, plan: raw, master: null, cards: [] } },
    );
    expect(step(composedBare.footer)).toEqual([]);
    expect(has(composedBare.footer, "slot-etsy-hero-reference-upload")).toBe(
      true,
    );
    expect(has(composedBare.panel, "realism-etsy-hero")).toBe(true);
  });

  it("on a composed frame the popover offers no paid setting before the cut-out", () => {
    const MAKE = "setting-etsy-hero-make";
    for (const cutout of ["off", "none", "running", "failed"] as const) {
      // One board: a composed frame with no setting, one with a setting
      // found, and one the model draws, where it is offered as before.
      const { panel, other } = hero({
        setting: { cutout },
        beside: {
          "in-use": {
            realism: "composed",
            setting: { cutout, state: "found" },
          },
          lifestyle: { realism: null, setting: { cutout } },
        },
      });
      expect(has(panel, MAKE), cutout).toBe(false);
      expect(has(panel, "setting-etsy-hero-status"), cutout).toBe(true);
      const found = other("in-use");
      expect(has(found, "setting-etsy-in-use-make"), cutout).toBe(false);
      expect(has(found, "setting-etsy-in-use-status"), cutout).toBe(true);
      expect(
        has(other("lifestyle"), "setting-etsy-lifestyle-make"),
        cutout,
      ).toBe(true);
    }
    // Once cut out it is offered: for a first setting, and for another one
    // before a found one is mounted.
    expect(has(hero().panel, MAKE)).toBe(true);
    const found = hero({ setting: { state: "found" } }).panel;
    expect(has(found, MAKE)).toBe(true);
    expect(has(found, "mount-etsy-hero-start")).toBe(true);
    // Not over the month's limit, for a composed frame.
    expect(has(hero({}, { fits: () => false }).panel, MAKE)).toBe(false);
  });

  it("a step that cannot be paid says why in the reader's words, and the popover sells it no more", () => {
    const words = {
      owner:
        "It could cost up to $0.13, over what is left of this month's limit. A cheaper model may fit.",
      member: "Over this month's limit: ask Ana.",
    };
    const over = { fits: () => false };
    const owner = hero({}, over);
    expect(owner.footer).toContain(words.owner);
    expect(step(owner.footer)).toEqual([]);
    const member = hero(
      { setting: { owner: false } },
      { ...over, limit: { whose: "member", ask: "Ana" } },
    );
    expect(member.footer).toContain(words.member);
    expect(member.footer).not.toContain("$");
    expect(step(member.footer)).toEqual([]);

    // The queue prices no setting on this model.
    for (const limit of [OWNER, { whose: "member", ask: "Ana" }]) {
      const { panel, footer } = hero({ setting: { price: null } }, { limit });
      expect(footer).toContain(
        "This frame's model cannot make a setting now; pick another under Model.",
      );
      expect(step(footer)).toEqual([]);
      expect(has(panel, "setting-etsy-hero-make")).toBe(false);
    }
  });

  it("with no key the owner is sent to the providers, and a member told whom to ask", () => {
    const notes = [
      { provider: "openai", keyPresent: false, lastError: null },
      { provider: "google", keyPresent: false, lastError: null },
    ];
    const owner = hero(
      { setting: { blocked: "OpenAI has no key.", owner: true } },
      { notes },
    );
    expect(step(owner.footer)).toEqual(["providers"]);
    expect(owner.footer).toContain(
      "Kiln makes the empty scene first. Laying your photo on it after is free.",
    );
    const member = hero(
      { setting: { blocked: "Ask Ana.", owner: false } },
      { notes, limit: { whose: "member", ask: "Ana" } },
    );
    expect(step(member.footer)).toEqual([]);
    expect(member.footer).toMatch(/ask Ana/i);
    expect(member.panel).not.toContain("/settings#providers");
    // What costs nothing needs no key.
    expect(
      step(
        hero(
          { setting: { state: "found", blocked: "OpenAI has no key." } },
          { notes },
        ).footer,
      ),
    ).toEqual(["mount"]);
  });

  it("the other provider's missing key changes nothing", () => {
    const notes = [
      { provider: "openai", keyPresent: true, lastError: null },
      { provider: "google", keyPresent: false, lastError: null },
    ];
    expect(step(hero({}, { notes }).footer)).toEqual(["make"]);
  });

  it("the footer and the popover show one price", () => {
    const { panel, footer } = hero();
    const at = panel.indexOf('data-testid="setting-etsy-hero-make"');
    const popover = panel.slice(at, panel.indexOf("</button>", at));
    const amount = /\$0\.12.{0,3}0\.13/;
    expect(popover).toMatch(amount);
    expect(footer).toMatch(amount);
  });

  it("its models are priced as a setting is asked for, at 2K", () => {
    // Instagram asks for 1K, Etsy for 2K: only a composed frame moves.
    const social = planProject({
      product,
      type: "launch",
      destinationIds: ["etsy", "instagram"],
      catalog: CATALOG,
    });
    const sizes = (realism: Realism | null) => {
      picked.frames = {};
      hero(
        {},
        {
          board: {
            ...board,
            plan: { ...social, ...(realism ? { realism } : {}) },
            cards: slotCards(social, master, product).map((c) => ({
              ...c,
              model: { ...c.model, ...GPT },
            })),
          },
        },
      );
      return Object.fromEntries(
        Object.entries(picked.frames).map(([id, f]) => [id, f?.size]),
      );
    };
    const today = sizes(null);
    expect(today["etsy.hero"]).toBe("2k");
    expect(today["instagram.hook"]).not.toBe("2k");
    const composed = sizes("composed");
    expect(composed).toEqual({ ...today, "instagram.hook": "2k" });
  });

  it("what the model reads leaves out a prompt that is not sent", () => {
    const composed = hero().panel;
    expect(has(composed, "tune-etsy-hero-prompt")).toBe(false);
    expect(composed).not.toContain("PROMPT the drawn take sends");
    expect(composed).not.toContain("NEGATIVE the drawn take sends");
    const drawn = hero({ realism: null }).panel;
    expect(has(drawn, "tune-etsy-hero-prompt")).toBe(true);
    expect(drawn).toContain("PROMPT the drawn take sends");
    expect(drawn).toContain("NEGATIVE the drawn take sends");
  });

  it("how the take on show was made does not change with the dial", () => {
    for (const realism of ["composed", "generated", null] as const) {
      const mounted = hero(
        { realism, take: MOUNTED, setting: { state: "found", take: "take" } },
        {
          composed: { "etsy.hero": "GPT Image 2" },
          checks: { "etsy.hero": null },
        },
      ).panel;
      expect(mounted, String(realism)).toContain(
        "composed · your photo on a GPT Image 2 setting",
      );
      const drawn = hero(
        { realism, take: TAKE },
        { checks: { "etsy.hero": null } },
      ).panel;
      expect(drawn, String(realism)).not.toContain("composed · your photo");
      expect(has(drawn, "slot-check-again-etsy.hero")).toBe(true);
    }
  });
});
