import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SlotComposed,
  SlotOvertaken,
} from "@/components/projects/slot-composed";
import type { useSlotPanel } from "@/components/projects/slot-panel-state";
import { TakeButton } from "@/components/projects/slot-tune";
import {
  composedFrame,
  type Given,
  givenOf,
  NOT_CUT,
  NOT_LAID,
  REPLACED,
  REPLACES,
  ROWS,
} from "@/lib/__tests__/fixtures/composed-frame";
import { CUTOUTS_FULL } from "@/lib/cutout-words";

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
vi.mock("@/app/actions/frame-cutout", () => ({
  cutOutFrameAction: async (input: unknown) => {
    page.sent.push(["cutout", input]);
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
const footer = (over: Partial<Footer> = {}): Footer => ({
  lines: [],
  action: null,
  approve: false,
  price: null,
  ended: null,
  refusal: null,
  providers: false,
  ...over,
});
// The foot of a frame in this state, as the board hands it over.
const footOf = (given: Given): Footer => composedFrame(given).footer;
const MAKE = footOf({});
const AGAIN = footOf({ state: "cut-off" });
const LOOK = footOf({ state: "unchecked" });
const MOUNT = footOf({ state: "found" });
const CUT = footOf({ cutout: "none" });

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
  it.each(ROWS)(
    "$name: its one button, its words and its price",
    ({ given, offer, button, link }) => {
      const markup = draw(footOf(given));
      const id = {
        cutout: "cutout",
        pay: "make",
        look: "look",
        mount: "mount",
      };
      // Beside it, only the way to the product's page and the mount's own.
      expect(buttons(markup).sort()).toEqual(
        [
          ...(offer ? [id[offer]] : []),
          ...(link ? ["product"] : []),
          ...(given.mounted ? ["adjust"] : []),
        ].sort(),
      );
      if (link) {
        const way = elementOf(markup, `${ID}-product`);
        expect(way).toMatch(/^<a\b[^>]*href="\/products\/product-1/);
        expect(way).toContain("Open the product");
      }
      if (!offer) return;
      const control = elementOf(markup, `${ID}-${id[offer]}`);
      expect(control.startsWith("<button")).toBe(true);
      const price = offer === "pay" ? " ≈ $0.12–0.13" : "";
      expect(said(markup, `${ID}-${id[offer]}`)).toBe(`${button}${price}`);
    },
  );

  it("what the foot leads to is tall enough for a finger, on a phone too", () => {
    for (const { name, given, offer, link } of ROWS) {
      const markup = draw(footOf(given));
      const lead =
        offer === null ? link && "product" : offer === "pay" ? "make" : offer;
      if (!lead) continue;
      expect(
        tagOf(markup, `${ID}-${lead}`)
          .match(/class="([^"]*)"/)?.[1]
          .split(" "),
        name,
      ).toContain("min-h-11");
    }
  });

  it("a cut-out that fetches the model says so once, tried again too, and nothing else does", () => {
    const MODEL = "The first cut-out fetches Kiln's model once (224\u00a0MB).";
    const fetches = (given: Given) =>
      draw(footOf({ ...given, fetchesModel: true })).split(MODEL).length - 1;
    expect(fetches({ cutout: "none" })).toBe(1);
    expect(fetches({ cutout: "failed", reason: "timeout" })).toBe(1);
    // Beside the button, not in what failed.
    const failed = footOf({ cutout: "failed", fetchesModel: true });
    expect(said(draw(failed), `${ID}-alert`)).not.toContain("224");
    expect(draw(CUT)).not.toContain(MODEL);
    for (const given of [
      { cutout: "failed", reason: "photo" },
      { cutout: "queued" },
      { cutout: "running" },
      {},
      { cutout: "none", state: "running" },
    ] as Given[]) {
      expect(fetches(given), JSON.stringify(given)).toBe(0);
    }
  });

  it("what a new take replaces is a note of its own, never part of a failure", () => {
    for (const [name, words] of [
      ["cut out, the setting failed", REPLACED],
      ["the mount failed", REPLACES],
      ["cut out, no setting", REPLACED],
      ["the mount waits its turn", REPLACES],
    ] as const) {
      const markup = draw(footOf({ ...givenOf(name), take: "take" }));
      expect(said(markup, `${ID}-alert`), name).not.toContain("replaces");
      const status = elementOf(markup, `${ID}-status`);
      const at = status.indexOf(words);
      expect(at, name).toBeGreaterThan(-1);
      expect(status.slice(status.lastIndexOf("<p", at), at), name).toContain(
        "text-on-surface-mid",
      );
      expect(tagOf(markup, `${ID}-status`), name).not.toContain("-mb-2");
    }
  });

  it("a price whose two ends round alike is said once", () => {
    const priced = (typical: number, max: number) =>
      said(draw({ ...MAKE, price: { typical, max } }), `${ID}-make`);
    expect(priced(0.117, 0.127)).toContain("≈ $0.12–0.13");
    expect(priced(0.191, 0.194)).toMatch(/≈ \$0\.19$/);
    expect(priced(0.004, 0.004)).toMatch(/≈ \$0\.004$/);
  });

  it("a step that cannot be paid says why; only the owner is sent to the providers", () => {
    const refusal = "OpenAI has no key.";
    const blocked = { ...MAKE, action: null, price: null, refusal };
    const owner = draw({ ...blocked, providers: true });
    expect(owner).toContain(MAKE.lines[0]);
    expect(owner).toContain(refusal);
    expect(buttons(owner)).toEqual(["providers"]);
    const way = tagOf(owner, `${ID}-providers`);
    expect(way).toContain('href="/settings#providers"');
    // Tall enough for a finger, as every step's button.
    expect(way).toMatch(/class="[^"]*\bmin-h-11\b/);
    const member = draw(blocked);
    expect(member).toContain(refusal);
    expect(buttons(member)).toEqual([]);
    expect(member).not.toContain("/settings");
  });

  // Each state as the page passes into it from the one before.
  const FOLLOWS: [string, Given, Given, string][] = [
    ["the cut-out starts", { cutout: "none" }, { cutout: "running" }, ""],
    ["the cut-out fails", { cutout: "running" }, { cutout: "failed" }, NOT_CUT],
    ["the cut-out is done", { cutout: "running" }, {}, ""],
    ["the setting is queued", {}, { state: "queued", asks: true }, ""],
    [
      "the setting fails",
      { state: "running", asks: true },
      givenOf("cut out, the setting failed"),
      "The setting failed. OpenAI answered 503.",
    ],
    [
      "the mount waits its turn",
      { state: "running", asks: true },
      givenOf("the mount waits its turn"),
      "",
    ],
    [
      "the mount is being made",
      givenOf("the mount waits its turn"),
      givenOf("the mount is being made"),
      "",
    ],
    [
      "the mount fails",
      givenOf("the mount is being made"),
      givenOf("the mount failed"),
      NOT_LAID,
    ],
    [
      "the mount lands",
      givenOf("the mount is being made"),
      givenOf("mounted, to review"),
      "",
    ],
  ];
  const regionsOf = (markup: string) =>
    [`${ID}-status`, `${ID}-alert`].map((id) => ({
      // Which element it is, and how it is announced: the same before and
      // after, wherever the words land.
      is: ["role", "aria-live"].map(
        (name) => tagOf(markup, id).match(new RegExp(`${name}="([^"]*)"`))?.[1],
      ),
      tag: tagOf(markup, id),
      said: said(markup, id),
    }));

  it.each(FOLLOWS)(
    "%s: it is read out in a region that was there without it, a failure in the alert alone",
    (_name, before, after, failure) => {
      const step = footOf(after);
      // Turned to Composed: both regions are in the page with nothing in them.
      const empty = regionsOf(draw(footer()));
      const was = regionsOf(draw(footOf(before)));
      const now = regionsOf(draw(step));
      expect(empty.map((r) => r.said)).toEqual(["", ""]);
      for (const regions of [empty, was, now]) {
        const [status, alert] = regions;
        expect(status.is).toEqual([undefined, "polite"]);
        expect(alert.is[0] === "alert" || alert.is[1] === "assertive").toBe(
          true,
        );
        for (const { tag } of regions) {
          expect(tag.match(/class="([^"]*)"/)?.[1] ?? "").not.toMatch(
            /(^|\s)(hidden|empty:hidden|invisible|sr-only)(\s|$)/,
          );
          expect(tag).not.toMatch(/aria-hidden="true"|\shidden=""/);
        }
      }
      expect(was[1].said).toBe("");
      expect(now[1].said).toBe(failure);
      if (failure) {
        expect(now[0].said).not.toContain(failure);
      } else {
        expect(was[0].said).not.toContain(step.lines.join(" "));
        expect(now[0].said).toContain(step.lines.join(" "));
      }
    },
  );
});

describe("a composed frame's step, clicked", () => {
  const settled = () => Promise.all(page.asked);

  it("making a setting, or another, sends what the page showed: the most it may cost, that Kiln mounts it, and when the last one ended", async () => {
    const ENDED = "2026-12-28T10:00:00.123Z";
    for (const [shown, ended] of [
      [MAKE, null],
      [AGAIN, null],
      [footOf({ state: "cut-off", ended: ENDED }), ENDED],
    ] as const) {
      page.sent = [];
      page.slots = [];
      page.answer = { queued: 1 };
      draw(shown);
      page.clicks[`${ID}-make`]?.();
      await settled();
      expect(page.sent).toEqual([
        ["make", { ...FRAME, shownMaxMicros: 127_000, mounts: true, ended }],
      ]);
    }
  });

  it("looking again, cutting out and cutting out again send the frame alone", async () => {
    page.answer = { ok: true };
    for (const [shown, id] of [
      [LOOK, "look"],
      [CUT, "cutout"],
      [footOf({ cutout: "failed" }), "cutout"],
    ] as const) {
      page.sent = [];
      page.slots = [];
      page.asked = [];
      draw(shown);
      page.clicks[`${ID}-${id}`]?.();
      await settled();
      expect(page.sent).toEqual([[id, FRAME]]);
    }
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
      making: null,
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
      [CUT, "cutout", CUTOUTS_FULL],
    ] as const) {
      page.slots = [];
      page.asked = [];
      page.answer = { error: words };
      // Read out where it was empty.
      expect(said(draw(shown), `${ID}-alert`), id).toBe("");
      page.clicks[`${ID}-${id}`]?.();
      await settled();
      const markup = draw(shown);
      expect(said(markup, `${ID}-alert`), id).toBe(words);
      expect(said(markup, `${ID}-status`), id).not.toContain(words);
      expect(buttons(markup), id).toEqual([id]);
    }
  });

  it("a control waits while its answer is on its way", () => {
    for (const [shown, id] of [
      [MAKE, "make"],
      [LOOK, "look"],
      [MOUNT, "mount"],
      [CUT, "cutout"],
    ] as const) {
      page.slots = [];
      page.answer = new Promise(() => {});
      draw(shown);
      page.clicks[`${ID}-${id}`]?.();
      const markup = draw(shown);
      expect(tagOf(markup, `${ID}-${id}`), id).toMatch(/disabled=""/);
      // The button says so, and the status to who does not see it.
      const words = said(markup, `${ID}-${id}`).match(/^\p{L}[^…]*…/u)?.[0];
      expect(words, id).toBeDefined();
      expect(said(markup, `${ID}-status`), id).toContain(words);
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
    draw(footOf(givenOf("mounted, to review")));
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

  it("a scene refused because the frame was turned to Generated is said there, where its button was", async () => {
    const STALE =
      "This frame changed since you opened this page, so nothing was made or charged. See how it is now, then ask again.";
    page.panel = shared();
    for (const [answer, told] of [
      [{ error: STALE, planChanged: true }, [["overtaken", "scene"]]],
      [{ error: STALE }, []],
    ] as const) {
      page.slots = [];
      page.told = [];
      page.answer = answer;
      draw(MAKE);
      page.clicks[`${ID}-make`]?.();
      await Promise.all(page.asked);
      expect(page.told).toEqual([["overtaken", false], ...told]);
      // While the step is there, it is said beside its button.
      expect(said(draw(MAKE), `${ID}-alert`)).toBe(STALE);
    }
    page.panel = shared({ overtaken: "scene" });
    expect(said(foot(null), "slot-etsy-hero-overtaken")).toBe(STALE);
    expect(said(foot("off"), "slot-etsy-hero-overtaken")).toBe(
      "This frame is switched off now, so no take was made.",
    );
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
