import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SlotComposed,
  SlotOvertaken,
} from "@/components/projects/slot-composed";
import type { useSlotPanel } from "@/components/projects/slot-panel-state";
import { TakeButton } from "@/components/projects/slot-tune";

// A Composed frame's next step as drawn, with its state kept between renders
// as in slot-mount.test.ts: what a click sets is seen by the next render. The
// actions are a record of what they were asked.
const page = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  asked: [] as Promise<unknown>[],
  effects: [] as (() => unknown)[],
  clicks: {} as Record<string, ((event?: unknown) => void) | undefined>,
  // What the panel shares, and what it was told.
  panel: null as unknown,
  told: [] as unknown[][],
  answer: {} as unknown,
  sent: [] as [string, unknown][],
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const kept = <T>(first: T): [T, (next: T | ((was: T) => T)) => void] => {
    const slot = page.at++;
    if (!(slot in page.slots)) page.slots[slot] = first;
    return [
      page.slots[slot] as T,
      (next) => {
        page.slots[slot] =
          typeof next === "function"
            ? (next as (was: T) => T)(page.slots[slot] as T)
            : next;
      },
    ];
  };
  const useState = <T>(initial: T | (() => T)) => {
    const [first] = react.useState(initial);
    return kept(first);
  };
  const useTransition = () => [
    false,
    (work: () => unknown) => {
      page.asked.push(Promise.resolve(work()));
    },
  ];
  return {
    ...react,
    useState,
    useTransition,
    useEffect: (run: () => unknown) => void page.effects.push(run),
  };
});
vi.mock("@/components/projects/slot-panel-state", async (original) => ({
  ...(await original<object>()),
  useSlotPanel: () => page.panel,
}));
vi.mock("@/app/actions/generation", () => ({
  enqueueGenerationAction: async (input: unknown) => {
    page.sent.push(["take", input]);
    return page.answer;
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("@/app/actions/frame-setting", () => ({
  makeSettingAction: async (input: unknown) => {
    page.sent.push(["make", input]);
    return page.answer;
  },
  lookAgainSettingAction: async (input: unknown) => {
    page.sent.push(["look", input]);
    return page.answer;
  },
}));
vi.mock("@/app/actions/frame-mount", () => ({
  mountProductAction: async (input: unknown) => {
    page.sent.push(["mount", input]);
    return page.answer;
  },
}));
vi.mock("@/components/ui/button", async (original) => {
  const real = await original<typeof import("@/components/ui/button")>();
  const react = await import("react");
  type Props = Parameters<typeof real.Button>[0] & { "data-testid"?: string };
  return {
    ...real,
    Button: (props: Props) => {
      const id = props["data-testid"];
      if (id) page.clicks[id] = props.onClick as (typeof page.clicks)[string];
      return react.createElement(real.Button, props);
    },
  };
});

type Props = Parameters<typeof SlotComposed>[0];
type Footer = NonNullable<Props["footer"]>;
const ID = "composed-etsy-hero";
const FRAME = {
  projectId: "project-1",
  destinationId: "etsy",
  slotKey: "hero",
};
const PRICE = { typical: 0.117, max: 0.127 };
const footer = (over: Partial<Footer> = {}): Footer => ({
  lines: [],
  action: null,
  approve: false,
  price: null,
  refusal: null,
  providers: false,
  ...over,
});
const MAKE = footer({
  lines: [
    "Kiln makes the empty scene, then lays your own photo on it. You pay for the scene only.",
  ],
  action: "make",
  price: PRICE,
});
const AGAIN = footer({
  lines: ["The marker runs off the edge of this setting."],
  action: "again",
  price: PRICE,
});
const LOOK = footer({
  lines: ["Kiln could not look for the marker this time."],
  action: "look",
});
const MOUNT = footer({
  lines: ["Your setting is ready."],
  action: "mount",
});
const PRODUCT = footer({
  lines: ["Cut out your product's photo first, on its page; it is free."],
  action: "product",
});
const NOTHING = footer({ lines: ["Making the setting…"] });

function draw(shown: Footer, mount: Props["mount"] = null): string {
  page.at = 0;
  page.clicks = {};
  return renderToStaticMarkup(
    createElement(SlotComposed, {
      ...FRAME,
      footer: shown,
      productHref: "/products/product-1",
      mount,
    }),
  )
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll("<!-- -->", "");
}

function tagOf(markup: string, testId: string): string {
  const tag = markup.match(
    new RegExp(`<[a-z]+\\b[^>]*data-testid="${testId}"[^>]*>`),
  )?.[0];
  if (!tag) throw new Error(`no ${testId} in the markup`);
  return tag;
}
function elementOf(markup: string, testId: string): string {
  const open = tagOf(markup, testId);
  const name = open.match(/^<([a-z]+)/)?.[1];
  const from = markup.indexOf(open);
  return markup.slice(from, markup.indexOf(`</${name}>`, from));
}
const said = (markup: string, testId: string) =>
  elementOf(markup, testId)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const buttons = (markup: string) =>
  [...markup.matchAll(/data-testid="composed-etsy-hero-([a-z]+)"/g)]
    .map((m) => m[1])
    .filter((id) => id !== "status" && id !== "alert");

beforeEach(() => {
  page.slots = [];
  page.asked = [];
  page.sent = [];
  page.answer = {};
  page.effects = [];
  page.panel = null;
  page.told = [];
});

type Panel = NonNullable<ReturnType<typeof useSlotPanel>>;
const shared = (over: Partial<Panel> = {}): Panel => ({
  settingOpen: false,
  settingFrom: null,
  openSetting: (...args) => void page.told.push(["open", ...args]),
  overtaken: false,
  setOvertaken: (is) => void page.told.push(["overtaken", is]),
  ...over,
});

describe("a composed frame's step, as drawn", () => {
  it.each<[string, Footer, string, string, string]>([
    ["make this scene", MAKE, "make", "Make this scene", "button"],
    ["make another scene", AGAIN, "make", "Make another scene", "button"],
    ["look again", LOOK, "look", "Look again", "button"],
    ["mount", MOUNT, "mount", "Mount my product", "button"],
    ["the product's page", PRODUCT, "product", "Open the product", "a"],
  ])(
    "%s: its sentence and one named control",
    (_name, shown, id, words, tag) => {
      const markup = draw(shown);
      expect(markup).toContain(shown.lines[0]);
      expect(buttons(markup)).toEqual([id]);
      const control = elementOf(markup, `${ID}-${id}`);
      expect(control.startsWith(`<${tag}`)).toBe(true);
      expect(said(markup, `${ID}-${id}`)).toContain(words);
    },
  );

  it("only a paid step shows a price", () => {
    for (const shown of [MAKE, AGAIN]) {
      const words = said(draw(shown), `${ID}-make`);
      expect(words).toContain("0.12");
      expect(words).toContain("0.13");
    }
    for (const shown of [LOOK, MOUNT, PRODUCT, NOTHING]) {
      expect(draw(shown)).not.toContain("$");
    }
  });

  it("a price whose two ends round alike is said once", () => {
    const priced = (typical: number, max: number) =>
      said(draw({ ...MAKE, price: { typical, max } }), `${ID}-make`);
    expect(priced(0.117, 0.127)).toContain("≈ $0.12–0.13");
    expect(priced(0.191, 0.194)).toMatch(/≈ \$0\.19$/);
    expect(priced(0.004, 0.004)).toMatch(/≈ \$0\.004$/);
  });

  it("the product's page is a link to it", () => {
    expect(tagOf(draw(PRODUCT), `${ID}-product`)).toContain(
      'href="/products/product-1',
    );
  });

  it("with nothing to do now it says so and offers no control", () => {
    const markup = draw(NOTHING);
    expect(said(markup, `${ID}-status`)).toBe("Making the setting…");
    expect(buttons(markup)).toEqual([]);
  });

  it("a step that cannot be paid says why; only the owner is sent to the providers", () => {
    const refusal = "OpenAI has no key.";
    const blocked = { ...MAKE, action: null, price: null, refusal };
    const owner = draw({ ...blocked, providers: true });
    expect(owner).toContain(MAKE.lines[0]);
    expect(owner).toContain(refusal);
    expect(buttons(owner)).toEqual(["providers"]);
    expect(tagOf(owner, `${ID}-providers`)).toContain(
      'href="/settings#providers"',
    );
    const member = draw(blocked);
    expect(member).toContain(refusal);
    expect(buttons(member)).toEqual([]);
    expect(member).not.toContain("/settings");
  });

  it("the places a sentence appears in are there before it does, in every step", () => {
    for (const shown of [
      footer(),
      MAKE,
      AGAIN,
      LOOK,
      MOUNT,
      PRODUCT,
      NOTHING,
    ]) {
      const markup = draw(shown);
      const status = tagOf(markup, `${ID}-status`);
      expect(status).toContain('aria-live="polite"');
      const alert = tagOf(markup, `${ID}-alert`);
      expect(alert).toMatch(/role="alert"|aria-live="assertive"/);
      for (const tag of [status, alert]) {
        expect(tag.match(/class="([^"]*)"/)?.[1] ?? "").not.toMatch(
          /(^|\s)(hidden|empty:hidden|invisible)(\s|$)/,
        );
        expect(tag).not.toMatch(/aria-hidden="true"|\shidden=""/);
      }
      expect(said(markup, `${ID}-alert`)).toBe("");
      // What the board refreshes into is said there.
      if (shown.lines[0]) {
        expect(said(markup, `${ID}-status`)).toContain(shown.lines[0]);
      }
    }
  });
});

describe("a composed frame's step, clicked", () => {
  const settled = () => Promise.all(page.asked);

  it("making a setting, or another, sends the price shown as the most it may cost", async () => {
    for (const shown of [MAKE, AGAIN]) {
      page.sent = [];
      page.slots = [];
      page.answer = { queued: 1 };
      draw(shown);
      page.clicks[`${ID}-make`]?.();
      await settled();
      expect(page.sent).toEqual([
        ["make", { ...FRAME, shownMaxMicros: 127_000 }],
      ]);
    }
  });

  it("looking again sends the frame", async () => {
    page.answer = { ok: true };
    draw(LOOK);
    page.clicks[`${ID}-look`]?.();
    await settled();
    expect(page.sent).toEqual([["look", FRAME]]);
  });

  it("the mount sends the choices the setting's panel shows, as its own button does", async () => {
    page.answer = { ok: true };
    const view = {
      state: "ready",
      lines: [],
      start: "Mount my product",
      replaces: null,
      cutoutHref: null,
      steps: false,
      warnings: [],
    } as const;
    const first = {
      ...view,
      lines: [],
      warnings: [],
      front: null,
      light: null,
      nudge: { dx: 0, dy: 0, size: 0 },
    };
    draw(MOUNT, first);
    page.clicks[`${ID}-mount`]?.();
    await settled();
    expect(page.sent).toEqual([
      [
        "mount",
        {
          ...FRAME,
          nudge: { dx: 0, dy: 0, size: 0 },
          front: "nothing",
          light: "matched",
        },
      ],
    ]);

    page.sent = [];
    page.slots = [];
    draw(MOUNT, {
      ...first,
      front: "covering",
      light: "photo",
      nudge: { dx: 19, dy: -50, size: 2 },
    });
    page.clicks[`${ID}-mount`]?.();
    await settled();
    expect(page.sent).toEqual([
      [
        "mount",
        {
          ...FRAME,
          nudge: { dx: 0.19, dy: -0.5, size: 0.02 },
          front: "covering",
          light: "photo",
        },
      ],
    ]);
  });

  it("a refusal is announced in its words, and the control stays", async () => {
    for (const [shown, id, words] of [
      [
        MAKE,
        "make",
        "The estimate changed since it was shown; review it again.",
      ],
      [LOOK, "look", "That setting could not be fetched."],
      [
        MOUNT,
        "mount",
        "Kiln is already mounting a product; try again in a moment.",
      ],
    ] as const) {
      page.slots = [];
      page.asked = [];
      page.answer = { error: words };
      draw(shown);
      page.clicks[`${ID}-${id}`]?.();
      await settled();
      const markup = draw(shown);
      expect(said(markup, `${ID}-alert`), id).toBe(words);
      expect(buttons(markup), id).toEqual([id]);
    }
  });

  it("a control waits while its answer is on its way", () => {
    for (const [shown, id] of [
      [MAKE, "make"],
      [LOOK, "look"],
      [MOUNT, "mount"],
    ] as const) {
      page.slots = [];
      page.answer = new Promise(() => {});
      draw(shown);
      page.clicks[`${ID}-${id}`]?.();
      expect(tagOf(draw(shown), `${ID}-${id}`), id).toMatch(/disabled=""/);
    }
  });

  it("a refusal goes with a turn of the dial, and does not come back with it", async () => {
    page.answer = { error: "The estimate changed since it was shown." };
    draw(MAKE);
    page.clicks[`${ID}-make`]?.();
    await settled();
    expect(said(draw(MAKE), `${ID}-alert`)).toContain("estimate changed");
    // Generated: no step at the foot. Then Composed again.
    expect(said(draw(footer()), `${ID}-alert`)).toBe("");
    expect(said(draw(MAKE), `${ID}-alert`)).toBe("");
  });

  it("Move, resize or relight opens the setting's panel, from its own button", () => {
    page.panel = shared();
    draw({ ...AGAIN, adjust: true });
    const currentTarget = { name: "the button" };
    page.clicks[`${ID}-adjust`]?.({ currentTarget });
    expect(page.told).toEqual([["open", true, currentTarget]]);
    expect(page.sent).toEqual([]);
  });
});

describe("a drawn take refused after the plan changed under the page", () => {
  const PRICED = { typical: 0.06, max: 0.09 };
  const take = () => {
    page.at = 0;
    page.clicks = {};
    return renderToStaticMarkup(
      createElement(TakeButton, {
        projectId: "project-1",
        cardId: "etsy.hero",
        price: PRICED,
        label: "Take it again",
        testId: "take",
      }),
    ).replaceAll("&#x27;", "'");
  };
  const foot = (now: "composed" | "off" | null) => {
    page.effects = [];
    return renderToStaticMarkup(
      createElement(SlotOvertaken, { id: "slot-etsy-hero", now }),
    );
  };

  it("only a refusal that brought the board up to date is kept by the panel", async () => {
    page.panel = shared();
    for (const [answer, kept] of [
      [{ error: "Composed.", planChanged: true }, true],
      [{ error: "The estimate changed since it was shown." }, false],
      [{ error: "Over this month's limit." }, false],
      [{ queued: 1 }, false],
    ] as const) {
      page.slots = [];
      page.told = [];
      page.answer = answer;
      take();
      page.clicks.take?.();
      await Promise.all(page.asked);
      expect(page.told).toEqual([["overtaken", kept]]);
      // Under the button that was refused, in the queue's own words.
      if ("error" in answer) expect(take()).toContain(`>${answer.error}</p>`);
    }
  });

  it("the foot says what the frame is now, and nothing while it has nothing to say", () => {
    page.panel = shared({ overtaken: true });
    expect(said(foot("composed"), "slot-etsy-hero-overtaken")).toBe(
      "This frame is set to Composed now, so no take was made.",
    );
    expect(said(foot("off"), "slot-etsy-hero-overtaken")).toBe(
      "This frame is switched off now, so no take was made.",
    );
    expect(said(foot(null), "slot-etsy-hero-overtaken")).toBe("");
    page.panel = shared();
    for (const now of ["composed", "off", null] as const) {
      const markup = foot(now);
      expect(said(markup, "slot-etsy-hero-overtaken")).toBe("");
      const region = tagOf(markup, "slot-etsy-hero-overtaken");
      expect(region).toContain('role="alert"');
      expect(region).not.toMatch(/hidden/);
    }
  });

  it("once it stops being true it is forgotten", () => {
    page.panel = shared({ overtaken: true });
    foot("composed");
    const after = page.effects.map((run) => run());
    expect(page.told).toEqual([]);
    for (const undo of after) if (typeof undo === "function") undo();
    expect(page.told).toEqual([["overtaken", false]]);
    // Nothing is said yet: there is nothing to forget.
    page.told = [];
    foot(null);
    for (const run of page.effects) expect(run()).toBeUndefined();
  });
});
