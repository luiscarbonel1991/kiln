import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SlotMount } from "@/components/projects/slot-mount";
import {
  composedFrame,
  LAYING,
  NOT_LAID,
  WAITS,
} from "@/lib/__tests__/fixtures/composed-frame";
import type { MountView } from "@/lib/mount-words";

// The "Your product on it" section as drawn, with its state kept between
// renders as in slot-setting.test.ts: what a click sets is seen by the next
// render. The action is a record of what it was asked.
const page = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  asked: [] as Promise<unknown>[],
  clicks: {} as Record<string, (() => void) | undefined>,
  // A one-of-two group's choice, by the group's test id.
  choose: {} as Record<string, ((value: string) => void) | undefined>,
  answer: { ok: true } as unknown,
  sent: [] as unknown[],
  // The refs each render made, in order: a test hands one a stand-in to see
  // what is focused, since a static render attaches none.
  refs: [] as { current: unknown }[],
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
  const useRef = <T>(initial: T) => {
    const ref = { current: initial };
    page.refs.push(ref);
    return ref;
  };
  return { ...react, useState, useTransition, useRef, useEffect: () => {} };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("@/app/actions/frame-mount", () => ({
  mountProductAction: async (input: unknown) => {
    page.sent.push(input);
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
      if (id) page.clicks[id] = props.onClick as (() => void) | undefined;
      return react.createElement(real.Button, props);
    },
  };
});

vi.mock("radix-ui", async (original) => {
  const real = await original<typeof import("radix-ui")>();
  const react = await import("react");
  type Props = Parameters<typeof real.ToggleGroup.Root>[0] & {
    "data-testid"?: string;
  };
  const Root = (props: Props) => {
    const id = props["data-testid"];
    if (id && props.type === "single") {
      page.choose[id] = props.onValueChange as (value: string) => void;
    }
    return react.createElement(real.ToggleGroup.Root, props);
  };
  return { ...real, ToggleGroup: { ...real.ToggleGroup, Root } };
});

const root = join(import.meta.dirname, "..", "..", "..", "..");
const INTRO =
  "Kiln lays your own photo over the marker at its real size, matches the light and adds a contact shadow. Free.";

const READY: MountView = {
  state: "ready",
  lines: [INTRO],
  start: "Mount my product",
  replaces: "It replaces this frame's take.",
  cutoutHref: null,
  steps: false,
  making: null,
  front: null,
  light: null,
  nudge: { dx: 0, dy: 0, size: 0 },
  warnings: [],
};
const MOUNTED: MountView = {
  state: "mounted",
  lines: ["Your product is mounted: it is this frame's take now."],
  start: null,
  replaces: null,
  cutoutHref: null,
  steps: true,
  making: null,
  front: "nothing",
  light: "matched",
  nudge: { dx: 19, dy: -50, size: 0 },
  warnings: [
    "Magenta shows around your product here. Move it back over the marker, or make another setting.",
  ],
};
const NO_CUTOUT: MountView = {
  ...READY,
  state: "no-cutout",
  lines: [
    "Kiln mounts your product's own photo here once it is cut out. Cut it out on its page; it is free.",
  ],
  start: null,
  replaces: null,
  cutoutHref: "/products/product-1",
};

const text = (markup: string) =>
  markup
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll("<!-- -->", "");

function draw(mount: MountView): string {
  page.at = 0;
  page.clicks = {};
  page.choose = {};
  page.refs = [];
  return text(
    renderToStaticMarkup(
      createElement(SlotMount, {
        projectId: "project-1",
        destinationId: "etsy",
        slotKey: "hero",
        mount,
      }),
    ),
  );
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
  const to = markup.indexOf(`</${name}>`, from);
  return markup.slice(from, to + `</${name}>`.length);
}

const named = (element: string) => {
  const label = element.match(/aria-label="([^"]+)"/)?.[1];
  const visible = element.replace(/<[^>]+>/g, "").trim();
  return label ?? visible;
};

beforeEach(() => {
  page.slots = [];
  page.asked = [];
  page.sent = [];
  page.answer = { ok: true };
});

describe("the mount section, as drawn", () => {
  it("ready: its words, the start button and what it replaces", () => {
    const markup = draw(READY);
    expect(markup).toContain(INTRO);
    expect(markup).toContain("It replaces this frame's take.");
    const start = elementOf(markup, "mount-etsy-hero-start");
    expect(start.startsWith("<button")).toBe(true);
    expect(start).toContain("Mount my product");
    expect(named(start)).not.toBe("");
    // No steps before a mount.
    expect(markup).not.toContain("mount-etsy-hero-left");
  });

  it("with no cut-out it links to the product's page, never a start button", () => {
    const markup = draw(NO_CUTOUT);
    const link = elementOf(markup, "mount-etsy-hero-cutout");
    expect(link.startsWith("<a")).toBe(true);
    expect(link).toContain('href="/products/product-1"');
    expect(link).toContain("Open the product");
    expect(markup).not.toContain("mount-etsy-hero-start");
  });

  it("mounted: every step and each choice of the front and the light are buttons with test ids and names, and a warning is shown", () => {
    const markup = draw(MOUNTED);
    for (const step of [
      "left",
      "right",
      "up",
      "down",
      "smaller",
      "larger",
      "front-nothing",
      "front-covering",
      "light-matched",
      "light-photo",
    ]) {
      const button = elementOf(markup, `mount-etsy-hero-${step}`);
      expect(button.startsWith("<button")).toBe(true);
      expect(named(button)).not.toBe("");
    }
    expect(markup).toContain("Smaller");
    expect(markup).toContain("Larger");
    expect(markup).toContain(
      "Magenta shows around your product here. Move it back over the marker, or make another setting.",
    );
    // Nothing covers part of the marker: only the light offers its choice.
    const whole = draw({ ...MOUNTED, front: null });
    expect(whole).not.toContain("mount-etsy-hero-front");
    expect(whole).toContain('data-testid="mount-etsy-hero-light"');
  });

  it("mounted: the status, then the steps, then the choices, and the warnings last", () => {
    const markup = draw(MOUNTED);
    const at = (needle: string) => {
      const index = markup.indexOf(needle);
      expect(index).toBeGreaterThan(-1);
      return index;
    };
    const order = [
      at('data-testid="mount-etsy-hero-status"'),
      at('data-testid="mount-etsy-hero-left"'),
      at('data-testid="mount-etsy-hero-larger"'),
      at('data-testid="mount-etsy-hero-front"'),
      at('data-testid="mount-etsy-hero-light"'),
      at(MOUNTED.warnings[0]),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("the front and the light are labelled one-of-two groups, the current choice on", () => {
    const markup = draw({ ...MOUNTED, front: "covering", light: "photo" });
    for (const [group, label, choices] of [
      [
        "front",
        "In front",
        [
          ["nothing", "Nothing in front", false],
          ["covering", "Keep what covers the marker", true],
        ],
      ],
      [
        "light",
        "Light",
        [
          ["matched", "Match the setting", false],
          ["photo", "As in the photo", true],
        ],
      ],
    ] as const) {
      const root = tagOf(markup, `mount-etsy-hero-${group}`);
      expect(root).toContain(`aria-label="${label}"`);
      expect(root).toMatch(/role="radiogroup"/);
      expect(markup).toContain(`>${label}</`);
      for (const [key, words, on] of choices) {
        const item = elementOf(markup, `mount-etsy-hero-${group}-${key}`);
        expect(item).toContain(words);
        expect(item).toMatch(on ? /data-state="on"/ : /data-state="off"/);
      }
    }
  });

  it("the status and alert regions are in the page before they have text", () => {
    const markup = draw(READY);
    const status = elementOf(markup, "mount-etsy-hero-status");
    expect(status).toMatch(/aria-live="polite"/);
    expect(status.replace(/<[^>]+>/g, "").trim()).toBe("");
    const alert = tagOf(markup, "mount-etsy-hero-alert");
    expect(alert).toMatch(/role="alert"|aria-live="assertive"/);
    for (const testId of ["mount-etsy-hero-status", "mount-etsy-hero-alert"]) {
      const tag = tagOf(markup, testId);
      const classes = tag.match(/class="([^"]*)"/)?.[1] ?? "";
      expect(classes).not.toMatch(/(^|\s)(hidden|sr-only|invisible)(\s|$)/);
      expect(tag).not.toMatch(/aria-hidden="true"/);
    }
  });

  it("what Kiln's own mount is doing is said once, in a region that was there without it", () => {
    const heard = (markup: string) =>
      ["status", "alert"].map((part) =>
        elementOf(markup, `mount-etsy-hero-${part}`)
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
      );
    expect(heard(draw(READY))).toEqual(["", ""]);
    for (const [making, words] of [
      ["waiting", WAITS],
      ["running", LAYING],
      ["failed", NOT_LAID],
    ] as const) {
      const { mount } = composedFrame({
        state: "found",
        asks: true,
        making,
      }).setting;
      if (!mount) throw new Error("no section");
      const markup = draw(mount);
      expect(heard(markup).filter(Boolean), making).toEqual([words]);
      expect(markup.split(words), making).toHaveLength(2);
    }
  });

  it("a refusal is announced as an alert, and the button stays", async () => {
    const words = "Kiln is already mounting a product; try again in a moment.";
    page.answer = { error: words };
    draw(READY);
    page.clicks["mount-etsy-hero-start"]?.();
    await Promise.all(page.asked);
    const markup = draw(READY);
    expect(elementOf(markup, "mount-etsy-hero-alert")).toContain(words);
    expect(markup).toContain('data-testid="mount-etsy-hero-start"');
  });

  it("while mounting the button says so and waits, said once", () => {
    page.answer = new Promise(() => {});
    draw(READY);
    page.clicks["mount-etsy-hero-start"]?.();
    const markup = draw(READY);
    const start = elementOf(markup, "mount-etsy-hero-start");
    expect(start).toContain("Mounting your product…");
    expect(start).toMatch(/disabled=""/);
    // Seen once, on the button; the status region says it to a screen
    // reader only, so it is announced once.
    const status = elementOf(markup, "mount-etsy-hero-status");
    expect(status.replace(/<[^>]+>/g, "").trim()).toBe(
      "Mounting your product…",
    );
    expect(status).toMatch(
      /<p class="[^"]*\bsr-only\b[^"]*">Mounting your product…<\/p>/,
    );
    const seen = markup.replace(
      /<p class="[^"]*\bsr-only\b[^"]*">[^<]*<\/p>/g,
      "",
    );
    expect(seen.split("Mounting your product…")).toHaveLength(2);
  });

  it("after a successful start, focus moves to the status region, which can take it", async () => {
    const markup = draw(READY);
    expect(tagOf(markup, "mount-etsy-hero-status")).toMatch(/tabindex="-1"/i);
    const focused: string[] = [];
    const statusRef = () =>
      page.refs.find((ref) => ref.current === null) as { current: unknown };
    statusRef().current = { focus: () => focused.push("status") };
    page.clicks["mount-etsy-hero-start"]?.();
    await Promise.all(page.asked);
    expect(focused).toEqual(["status"]);

    // A refusal keeps the button, and the focus on it.
    focused.length = 0;
    page.slots = [];
    page.asked = [];
    page.answer = {
      error: "Kiln is already mounting a product; try again in a moment.",
    };
    draw(READY);
    statusRef().current = { focus: () => focused.push("status") };
    page.clicks["mount-etsy-hero-start"]?.();
    await Promise.all(page.asked);
    expect(focused).toEqual([]);
  });

  it("a step on a mounted take says it is mounting in the status region", () => {
    page.answer = new Promise(() => {});
    draw(MOUNTED);
    page.clicks["mount-etsy-hero-right"]?.();
    const status = elementOf(draw(MOUNTED), "mount-etsy-hero-status");
    expect(status).toContain("Mounting your product…");
  });

  it("the first mount sends the frame and the shown choices; each step sends a nudge on the 0.01 grid, exact", async () => {
    draw(READY);
    page.clicks["mount-etsy-hero-start"]?.();
    await Promise.all(page.asked);
    expect(page.sent).toEqual([
      {
        projectId: "project-1",
        destinationId: "etsy",
        slotKey: "hero",
        nudge: { dx: 0, dy: 0, size: 0 },
        front: "nothing",
        light: "matched",
      },
    ]);

    // From dx 0.19 and dy -0.50: one step right lands on 0.21 exactly
    // (never 0.19 + 0.02 = 0.21000000000000002), and a step up never goes
    // past the bound.
    const sentAfter = async (step: string) => {
      page.slots = [];
      page.sent = [];
      page.asked = [];
      draw(MOUNTED);
      page.clicks[`mount-etsy-hero-${step}`]?.();
      await Promise.all(page.asked);
      return page.sent as { nudge: { dx: number; dy: number; size: number } }[];
    };
    const right = await sentAfter("right");
    expect(right).toHaveLength(1);
    expect(right[0].nudge.dx).toBe(0.21);
    expect(right[0].nudge.dy).toBe(-0.5);
    const left = await sentAfter("left");
    expect(left[0].nudge.dx).toBe(0.17);
    const down = await sentAfter("down");
    expect(down[0].nudge.dy).toBe(-0.48);
    const larger = await sentAfter("larger");
    expect(larger[0].nudge.size).toBe(0.02);
    const smaller = await sentAfter("smaller");
    expect(smaller[0].nudge.size).toBe(-0.02);
    const up = await sentAfter("up");
    expect(up.every((s) => s.nudge.dy >= -0.5)).toBe(true);
    for (const sent of [...right, ...left, ...down, ...larger, ...smaller]) {
      for (const v of Object.values(sent.nudge)) {
        expect(Math.round(v * 100) / 100).toBe(v);
      }
    }
  });

  it("each choice of the light and the front mounts again; the current one sends nothing", async () => {
    const chosen = async (group: string, value: string) => {
      page.slots = [];
      page.sent = [];
      page.asked = [];
      draw({ ...MOUNTED, nudge: { dx: 0, dy: 0, size: 0 } });
      page.choose[`mount-etsy-hero-${group}`]?.(value);
      await Promise.all(page.asked);
      return page.sent;
    };
    const photo = await chosen("light", "photo");
    expect(photo).toHaveLength(1);
    expect(photo[0]).toMatchObject({ light: "photo", front: "nothing" });
    const covering = await chosen("front", "covering");
    expect(covering).toHaveLength(1);
    expect(covering[0]).toMatchObject({ front: "covering", light: "matched" });
    // The choice already on, or a click that turns it off, mounts nothing.
    expect(await chosen("light", "matched")).toHaveLength(0);
    expect(await chosen("front", "")).toHaveLength(0);
  });

  it("the file holds no raw hex colour", () => {
    const source = readFileSync(
      join(root, "src/components/projects/slot-mount.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
