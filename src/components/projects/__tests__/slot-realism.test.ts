import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SlotRealism } from "@/components/projects/slot-realism";

// The Realism row as drawn, with its state kept between renders as in
// slot-mount.test.ts: what a click sets is seen by the next render. The
// action is a record of what it was asked.
const page = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  asked: [] as Promise<unknown>[],
  clicks: {} as Record<string, (() => void) | undefined>,
  // The group's choice, by its test id.
  choose: {} as Record<string, ((value: string) => void) | undefined>,
  answer: undefined as unknown,
  sent: [] as unknown[],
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
  return { ...react, useState, useTransition, useEffect: () => {} };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("@/app/actions/frame-realism", () => ({
  setFrameRealismAction: async (input: unknown) => {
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

type Dial = Parameters<typeof SlotRealism>[0]["dial"];
const GENERATED: Dial = {
  value: "generated",
  composable: true,
  line: "The model draws your product. Small details can differ from the real one.",
  next: null,
  own: null,
};
const COMPOSED: Dial = {
  value: "composed",
  composable: true,
  line: "Your own photo on a generated scene. Best for a flat piece photographed from the front; a see-through or deep one may not look right.",
  next: null,
  own: null,
};
const APART: Dial = {
  ...COMPOSED,
  own: "Only this frame. The project uses Generated.",
};
const ID = "realism-etsy-hero";
const FRAME = {
  projectId: "project-1",
  destinationId: "etsy",
  slotKey: "hero",
};

function draw(dial: Dial): string {
  page.at = 0;
  page.clicks = {};
  page.choose = {};
  return renderToStaticMarkup(createElement(SlotRealism, { ...FRAME, dial }))
    .replaceAll("&#x27;", "'")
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

beforeEach(() => {
  page.slots = [];
  page.asked = [];
  page.sent = [];
  page.answer = undefined;
});

describe("the Realism row, as drawn", () => {
  it("is a named choice of two, the current one marked, with its line", () => {
    for (const dial of [GENERATED, COMPOSED]) {
      const markup = draw(dial);
      expect(markup).toContain("Realism");
      expect(tagOf(markup, ID)).toMatch(/aria-label(ledby)?="[^"]+"/);
      expect(said(markup, `${ID}-composed`)).toBe("Composed");
      expect(said(markup, `${ID}-generated`)).toBe("Generated");
      for (const key of ["composed", "generated"] as const) {
        const tag = tagOf(markup, `${ID}-${key}`);
        expect(tag.startsWith("<button")).toBe(true);
        expect(tag).toContain(
          `data-state="${dial.value === key ? "on" : "off"}"`,
        );
        expect(tag).not.toMatch(/disabled=""/);
      }
      expect(markup).toContain(dial.line);
      // Real is not offered until it works.
      expect(markup).not.toMatch(/>Real</);
    }
  });

  it("a choice that cannot be picked is disabled, with why under it", () => {
    for (const line of [
      "Composed is only for frames that show your product in a place; the model draws this one.",
      "Composed needs a product made from a photo; this one has none.",
      "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.",
    ]) {
      const markup = draw({ ...GENERATED, composable: false, line });
      expect(tagOf(markup, `${ID}-composed`)).toMatch(/disabled=""/);
      expect(tagOf(markup, `${ID}-generated`)).not.toMatch(/disabled=""/);
      expect(markup).toContain(line);
    }
    // A frame already Composed can still be set back.
    const stuck = draw({ ...COMPOSED, composable: false });
    expect(tagOf(stuck, `${ID}-composed`)).toContain('data-state="on"');
    expect(tagOf(stuck, `${ID}-generated`)).not.toMatch(/disabled=""/);
  });

  it("the choice that cannot be picked is described by its reason", () => {
    const line =
      "Composed is only for frames that show your product in a place; the model draws this one.";
    const markup = draw({ ...GENERATED, composable: false, line });
    const id = tagOf(markup, `${ID}-composed`).match(
      /aria-describedby="([^"]+)"/,
    )?.[1];
    expect(id).toBeTruthy();
    const from = markup.search(new RegExp(`<[a-z]+\\b[^>]*\\sid="${id}"`));
    expect(from).toBeGreaterThan(-1);
    const described = markup.slice(from).match(/^<([a-z]+)\b[^>]*>/);
    const until = markup.indexOf(`</${described?.[1]}>`, from);
    expect(markup.slice(from, until)).toContain(line);
  });

  it("both choices read as buttons, the one that is on by its border too", () => {
    const classes = (tag: string) =>
      (tag.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
    for (const dial of [GENERATED, COMPOSED]) {
      const markup = draw(dial);
      for (const key of ["composed", "generated"] as const) {
        const given = classes(tagOf(markup, `${ID}-${key}`));
        expect(given, key).toContain("border");
        expect(given.includes("border-primary"), key).toBe(dial.value === key);
      }
    }
    expect(classes(tagOf(draw(APART), `${ID}-everywhere`))).toContain(
      "text-foreground",
    );
  });

  it("says when the choice is for the next take", () => {
    const line = "This is for the next take.";
    expect(draw({ ...COMPOSED, next: line })).toContain(line);
    expect(draw(COMPOSED)).not.toContain(line);
  });

  it("use on every frame shows only when the frame's own choice differs", () => {
    const markup = draw(APART);
    expect(markup).toContain("Only this frame. The project uses Generated.");
    expect(said(markup, `${ID}-everywhere`)).toBe("Use on every frame");
    for (const dial of [COMPOSED, GENERATED]) {
      expect(draw(dial)).not.toContain("Only this frame");
      expect(draw(dial)).not.toContain(`${ID}-everywhere`);
    }
  });

  it("the places a sentence appears in are there before it does", () => {
    for (const dial of [GENERATED, COMPOSED, APART]) {
      const markup = draw(dial);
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
    }
  });
});

describe("turning the dial", () => {
  const settled = () => Promise.all(page.asked);

  it("picking the other choice sends it for this frame alone", async () => {
    draw(GENERATED);
    page.choose[ID]?.("composed");
    await settled();
    expect(page.sent).toEqual([
      { ...FRAME, realism: "composed", everywhere: false },
    ]);

    page.sent = [];
    draw(COMPOSED);
    page.choose[ID]?.("generated");
    await settled();
    expect(page.sent).toEqual([
      { ...FRAME, realism: "generated", everywhere: false },
    ]);
  });

  it("picking the one already on, or leaving the group empty, sends nothing", async () => {
    draw(COMPOSED);
    page.choose[ID]?.("composed");
    page.choose[ID]?.("");
    await settled();
    expect(page.sent).toEqual([]);
  });

  it("use on every frame sends the frame's own choice, and says what it did", async () => {
    draw(APART);
    page.clicks[`${ID}-everywhere`]?.();
    await settled();
    expect(page.sent).toEqual([
      { ...FRAME, realism: "composed", everywhere: true },
    ]);
    // The board refreshes: the row no longer differs, its status stays.
    expect(said(draw(COMPOSED), `${ID}-status`)).toContain(
      "Every frame without its own choice now uses Composed.",
    );

    page.slots = [];
    page.asked = [];
    draw({
      ...GENERATED,
      own: "Only this frame. The project uses Composed.",
    });
    page.clicks[`${ID}-everywhere`]?.();
    await settled();
    expect(said(draw(GENERATED), `${ID}-status`)).toContain(
      "Every frame without its own choice now uses Generated.",
    );
  });

  it("what it did is no longer said once another frame changes the project, or this one chooses", async () => {
    const DONE = "Every frame without its own choice now uses Composed.";
    draw(APART);
    page.clicks[`${ID}-everywhere`]?.();
    await settled();
    expect(said(draw(COMPOSED), `${ID}-status`)).toContain(DONE);
    // Another frame set the project to Generated: this one follows it.
    expect(draw(GENERATED)).not.toContain("now uses");
    // Or the project moved and this frame kept its own choice.
    expect(draw(APART)).not.toContain("now uses");
  });

  it("a refusal is announced in its words, and nothing is said to be done", async () => {
    const words =
      "Composed needs a product made from a photo; this one has none.";
    page.answer = { error: words };
    draw(APART);
    page.clicks[`${ID}-everywhere`]?.();
    await settled();
    const markup = draw(APART);
    expect(said(markup, `${ID}-alert`)).toBe(words);
    expect(markup).not.toContain("now uses");
    expect(markup).toContain(`${ID}-everywhere`);
  });
});
