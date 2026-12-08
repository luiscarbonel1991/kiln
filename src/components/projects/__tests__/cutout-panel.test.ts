import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CutoutPanel } from "@/components/projects/cutout-panel";
import {
  type CutoutView,
  cutoutPanel,
  MASK_UNREADABLE,
} from "@/lib/cutout-words";

// The cut-out panel as it is drawn. There is no browser here, so the panel
// is rendered to markup with its state kept between renders: what it sets
// is seen by the next render, its effects are run by the case, and the
// mask's probe is a stand-in the case answers.
const page = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  effects: [] as (() => unknown)[],
  asked: [] as Promise<unknown>[],
  clicks: {} as Record<string, (() => void) | undefined>,
  probes: [] as { onload?: () => void; onerror?: () => void; src?: string }[],
  answer: { error: "" } as unknown,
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
  const useEffect = (run: () => unknown) => {
    page.effects.push(run);
  };
  const useTransition = () => [
    false,
    (work: () => unknown) => {
      page.asked.push(Promise.resolve(work()));
    },
  ];
  return { ...react, useState, useEffect, useTransition };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("@/app/actions/products", () => ({
  cutOutPhotoAction: async () => page.answer,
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

const root = join(import.meta.dirname, "..", "..", "..", "..");
const PHOTO = "https://storage.test/products/front.png";
const MASK = "https://storage.test/masks/front.png";
const LOCAL = "birefnet-lite@de15b22";

const view = (over: Partial<CutoutView> = {}): CutoutView => ({
  photoUrl: PHOTO,
  state: "none",
  maskUrl: null,
  segmenter: LOCAL,
  reason: null,
  modelReady: true,
  ...over,
});

const text = (markup: string) =>
  markup
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");

// One render, then its effects: the next render sees what they set.
function draw(of: CutoutView): string {
  page.at = 0;
  page.effects = [];
  page.clicks = {};
  const markup = text(
    renderToStaticMarkup(
      createElement(CutoutPanel, {
        productId: "product-1",
        name: "Round coaster",
        view: of,
      }),
    ),
  );
  for (const run of page.effects) run();
  return markup;
}

// The class of the control with a test id, as drawn.
function classesOf(markup: string, testId: string): string[] {
  const tag = markup.match(
    new RegExp(`<[a-z]+\\b[^>]*data-testid="${testId}"[^>]*>`),
  )?.[0];
  if (!tag) throw new Error(`no ${testId} in the panel`);
  return (tag.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
}

// Whether a sentence sits where a screen reader is told of it: inside an
// <output>, a live region or an alert.
function announced(markup: string, sentence: string): boolean {
  const at = markup.indexOf(sentence);
  if (at < 0) throw new Error(`the panel does not say: ${sentence}`);
  const open: string[] = [];
  for (const tag of markup
    .slice(0, at)
    .matchAll(/<(\/?)([a-z0-9]+)([^>]*)>/g)) {
    const [whole, closing, name] = tag;
    if (closing) open.pop();
    else if (!whole.endsWith("/>") && !["img", "link"].includes(name))
      open.push(whole);
  }
  return open.some((tag) =>
    /^<output\b|role="(alert|status)"|aria-live="(polite|assertive)"/.test(tag),
  );
}

const DONE = view({ state: "done", maskUrl: MASK });
const DONE_SENTENCE = cutoutPanel(DONE).sentence;

describe("the cut-out panel, as drawn", () => {
  beforeEach(() => {
    page.slots = [];
    page.asked = [];
    page.probes = [];
    page.answer = { error: "" };
    vi.stubGlobal(
      "Image",
      class {
        onload?: () => void;
        onerror?: () => void;
        crossOrigin?: string;
        src?: string;
        constructor() {
          page.probes.push(this);
        }
      },
    );
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("its start and retry buttons have the size and shape of the page's own Save button", () => {
    const editor = readFileSync(
      join(root, "src/components/projects/product-editor.tsx"),
      "utf8",
    );
    const save = editor.match(
      /data-testid="product-save"[\s\S]*?className="([^"]*)"/,
    )?.[1];
    if (!save) throw new Error("the page's Save button was not found");
    const primary = save
      .split(/\s+/)
      .filter((name) => /^(h|rounded|px|font|shadow)-/.test(name));
    expect(primary).toEqual(
      expect.arrayContaining(["h-10", "rounded-field", "shadow-button"]),
    );

    expect(classesOf(draw(view()), "cutout-start")).toEqual(
      expect.arrayContaining(primary),
    );
    page.slots = [];
    expect(
      classesOf(
        draw(view({ state: "failed", reason: "crashed" })),
        "cutout-retry",
      ),
    ).toEqual(expect.arrayContaining(primary));
  });

  it("the button that shows the photo or the cut-out is as tall and as round as them", () => {
    draw(DONE);
    page.probes.at(-1)?.onload?.();
    const shown = classesOf(draw(DONE), "cutout-toggle");
    expect(shown).toEqual(expect.arrayContaining(["h-10", "rounded-field"]));
  });

  it("until the page knows it can read the mask, it does not say the photo is cut out", () => {
    const first = draw(DONE);
    expect(page.probes).toHaveLength(1);
    expect(first).not.toContain(DONE_SENTENCE);
    expect(first).not.toMatch(/Cut out by/);
    // Nor is the photo drawn through a mask yet, or a button offered for it.
    expect(first).not.toContain("mask-image");
    expect(first).not.toContain('data-testid="cutout-toggle"');
  });

  it("once the mask is read, it says the photo is cut out and shows it through the mask", () => {
    draw(DONE);
    page.probes.at(-1)?.onload?.();
    const shown = draw(DONE);
    expect(shown).toContain(DONE_SENTENCE);
    expect(shown).toContain("mask-image");
    expect(shown).not.toContain(MASK_UNREADABLE);
    expect(announced(shown, DONE_SENTENCE)).toBe(true);
  });

  it("a mask the page cannot read: the sentence about storage stands where the done sentence would", () => {
    draw(DONE);
    page.probes.at(-1)?.onerror?.();
    const shown = draw(DONE);
    expect(shown).toContain(MASK_UNREADABLE);
    expect(shown).not.toContain(DONE_SENTENCE);
    expect(shown).not.toMatch(/Cut out by/);
    // The photo shows whole, with no button to a cut-out nobody can see.
    expect(shown).not.toContain("mask-image");
    expect(shown).not.toContain('data-testid="cutout-toggle"');
  });

  it("the sentence about a mask the page cannot read is announced", () => {
    draw(DONE);
    page.probes.at(-1)?.onerror?.();
    expect(announced(draw(DONE), MASK_UNREADABLE)).toBe(true);
  });

  it("what the server answers when it refuses is announced", async () => {
    const refusal = "That product no longer exists.";
    page.answer = { error: refusal };
    draw(view());
    const start = page.clicks["cutout-start"];
    if (!start) throw new Error("the start button has no handler");
    start();
    await Promise.all(page.asked);

    const shown = draw(view());
    expect(shown).toContain(refusal);
    expect(announced(shown, refusal)).toBe(true);
  });
});
