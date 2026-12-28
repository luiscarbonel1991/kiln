import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingPanel, SlotSetting } from "@/components/projects/slot-setting";
import {
  ANGLE,
  composedFrame,
  type Given,
  settingOf,
} from "@/lib/__tests__/fixtures/composed-frame";
import type { MountView } from "@/lib/mount-words";
import type { FrameSettingView } from "@/lib/setting-words";

// The setting's trigger and panel as they are drawn. A closed popover is not
// rendered to markup, so the panel's content is drawn on its own
// (SettingPanel), with its state kept between renders as in
// cutout-panel.test.ts: what a click sets is seen by the next render.
const page = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  asked: [] as Promise<unknown>[],
  clicks: {} as Record<string, (() => void) | undefined>,
  answer: { queued: 1 } as unknown,
  sent: [] as unknown[],
  look: { ok: true } as unknown,
  // What the closed popover holds, not drawn.
  content: null as unknown,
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
vi.mock("radix-ui", async (original) => {
  const real = await original<typeof import("radix-ui")>();
  const Portal = ({ children }: { children?: unknown }) => {
    page.content = children;
    return null;
  };
  return { ...real, Popover: { ...real.Popover, Portal } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("@/app/actions/frame-setting", () => ({
  makeSettingAction: async (input: unknown) => {
    page.sent.push(input);
    return page.answer;
  },
  lookAgainSettingAction: async () => page.look,
}));
vi.mock("@/app/actions/frame-mount", () => ({
  mountProductAction: async () => ({ ok: true }),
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
const URL = "https://storage.test/settings/hero.png";
const CORNERS = {
  tl: [600, 700] as [number, number],
  tr: [1011, 702] as [number, number],
  br: [1010, 947] as [number, number],
  bl: [601, 946] as [number, number],
};

const view = (over: Partial<FrameSettingView> = {}): FrameSettingView =>
  ({
    state: "none",
    button: "Setting only",
    lines: [
      "The place alone, at your product's real size: a blank magenta marker stands where the product goes. The setting is never delivered.",
    ],
    sizeLine: "marker 5 x 3 in · facing the camera",
    foundLine: null,
    providers: null,
    image: null,
    outline: null,
    price: { typical: 0.19, max: 0.27 },
    make: "Make the setting",
    replaces: false,
    lookAgain: false,
    mount: null,
    ...over,
  }) as FrameSettingView;
const FOUND = view({
  state: "found",
  button: "Setting · marker found",
  lines: ["Kiln found where your product goes."],
  foundLine: "marker 412 x 248 px in a 1600 x 2000 setting",
  image: { url: URL, width: 1600, height: 2000 },
  outline: CORNERS,
  make: "Make another setting",
  replaces: true,
});
const UNCHECKED = view({
  state: "unchecked",
  button: "Setting · not looked at",
  lines: [
    "Kiln could not look for the marker this time. Looking again is free.",
  ],
  image: { url: URL, width: 1600, height: 2000 },
  lookAgain: true,
});

const PRODUCT = "/products/product-1?back=%2Fprojects%2Fproject-1";
const props = (setting: FrameSettingView) => ({
  productHref: PRODUCT,
  projectId: "project-1",
  destinationId: "etsy",
  slotKey: "hero",
  setting,
});

const text = (markup: string) =>
  markup
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");

function draw(setting: FrameSettingView): string {
  page.at = 0;
  page.clicks = {};
  return text(
    renderToStaticMarkup(createElement(SettingPanel, props(setting))),
  );
}

// The opening tag of the element with a test id.
function tagOf(markup: string, testId: string): string {
  const tag = markup.match(
    new RegExp(`<[a-z]+\\b[^>]*data-testid="${testId}"[^>]*>`),
  )?.[0];
  if (!tag) throw new Error(`no ${testId} in the markup`);
  return tag;
}

// The element with a test id, its content included (no nesting of its own
// tag name inside).
function elementOf(markup: string, testId: string): string {
  const open = tagOf(markup, testId);
  const name = open.match(/^<([a-z]+)/)?.[1];
  const from = markup.indexOf(open);
  const to = markup.indexOf(`</${name}>`, from);
  return markup.slice(from, to + `</${name}>`.length);
}

beforeEach(() => {
  page.slots = [];
  page.asked = [];
  page.answer = { queued: 1 };
  page.look = { ok: true };
});

describe("the setting's control, as drawn", () => {
  it("the trigger reads as a button with its state text, its test id and an accessible name", () => {
    for (const setting of [view(), FOUND, UNCHECKED]) {
      page.at = 0;
      const markup = text(
        renderToStaticMarkup(createElement(SlotSetting, props(setting))),
      );
      const trigger = elementOf(markup, "setting-etsy-hero-open");
      expect(trigger.startsWith("<button")).toBe(true);
      expect(trigger).toContain(setting.button);
      const label = trigger.match(/aria-label="([^"]+)"/)?.[1];
      const visible = trigger.replace(/<[^>]+>/g, "").trim();
      expect(label ?? visible).not.toBe("");
    }
  });

  it("the status line's live region is in the page before it has text", () => {
    const markup = draw(view());
    const status = elementOf(markup, "setting-etsy-hero-status");
    expect(status).toMatch(/aria-live="polite"/);
    expect(status.replace(/<[^>]+>/g, "").trim()).toBe("");
  });

  it("the empty status and alert regions are not hidden, so they are in the accessibility tree before their text", () => {
    const markup = draw(view());
    for (const testId of [
      "setting-etsy-hero-status",
      "setting-etsy-hero-alert",
    ]) {
      const tag = tagOf(markup, testId);
      const classes = tag.match(/class="([^"]*)"/)?.[1] ?? "";
      expect(classes.split(/\s+/)).not.toContain("hidden");
      expect(classes).not.toMatch(/(^|\s)[\w:-]*:hidden\b/);
      expect(classes).not.toMatch(/\b(sr-only|invisible)\b/);
      // Neither the hidden attribute nor aria-hidden.
      expect(tag).not.toMatch(/\shidden(\s|>|=)/);
      expect(tag).not.toMatch(/aria-hidden="true"/);
    }
  });

  it("the paid button says what the next setting is warned of, and no sentence twice", () => {
    const CAMERA =
      "Seen from above, your front photo may not sit right in this setting; set the camera to eye level.";
    const ONE_K =
      "This model makes the setting at 1K; your product will be sharper on a 2K model.";
    const times = (markup: string, words: string) =>
      markup.split(words).length - 1;
    const ahead = [CAMERA, ONE_K];
    const failed = view({ state: "failed", ahead });
    // A landed one already says the 1K line of its own.
    const landed = { ...FOUND, lines: [...FOUND.lines, ONE_K], ahead };
    for (const setting of [failed, landed]) {
      const markup = draw(setting);
      expect(times(markup, CAMERA)).toBe(1);
      expect(times(markup, ONE_K)).toBe(1);
      expect(elementOf(markup, "setting-etsy-hero-status")).not.toContain(
        CAMERA,
      );
      expect(markup.indexOf(CAMERA)).toBeLessThan(
        markup.indexOf('data-testid="setting-etsy-hero-make"'),
      );
    }
    // With no button, there is no spend to warn of.
    expect(times(draw({ ...failed, make: null }), CAMERA)).toBe(0);
    const held = { lines: ["Cut it out first."], failed: false };
    expect(times(draw({ ...failed, held }), CAMERA)).toBe(0);
  });

  it("the paid button sends what the panel showed: its price, whether Kiln mounts it, and when the last one ended", async () => {
    const ended = "2026-12-28T10:00:00.123Z";
    const given: Given = { state: "missing", ended };
    for (const [setting, mounts] of [
      [settingOf({ ...given, button: "setting" }), false],
      [composedFrame(given).setting, true],
      [composedFrame({ ...given, take: "approved" }).setting, true],
    ] as const) {
      page.sent = [];
      draw(setting);
      page.clicks["setting-etsy-hero-make"]?.();
      await Promise.all(page.asked);
      expect(page.sent).toEqual([
        {
          projectId: "project-1",
          destinationId: "etsy",
          slotKey: "hero",
          shownMaxMicros: 127_000,
          mounts,
          ended,
        },
      ]);
    }
  });

  it("a refusal is announced as an alert", async () => {
    page.answer = {
      error: "The setting for this frame is already in the queue.",
    };
    draw(view());
    const make = page.clicks["setting-etsy-hero-make"];
    expect(make).toBeTypeOf("function");
    make?.();
    await Promise.all(page.asked);
    const markup = draw(view());
    const alert = elementOf(markup, "setting-etsy-hero-alert");
    expect(alert).toMatch(/role="alert"/);
    expect(alert).toContain(
      "The setting for this frame is already in the queue.",
    );
  });

  it("a found marker is outlined from its corners over the setting, in the setting's own pixels", () => {
    const markup = draw(FOUND);
    const svg = markup.match(
      /<svg\b[^>]*viewBox="0 0 1600 2000"[^>]*>[\s\S]*?<\/svg>/,
    )?.[0];
    if (!svg) throw new Error("no outline drawn in the setting's pixels");
    expect(svg).toMatch(/preserveAspectRatio="none"/);
    const points = svg.match(/<polygon\b[^>]*points="([^"]+)"/)?.[1];
    expect(
      points
        ?.trim()
        .split(/[\s,]+/)
        .map(Number),
    ).toEqual([600, 700, 1011, 702, 1010, 947, 601, 946]);
    expect(svg).toMatch(/prov-recipe/);
    // No outline without a found marker.
    expect(draw(UNCHECKED)).not.toMatch(/<polygon\b/);
  });

  it("where the found marker sits is drawn as a measurement, in mono, not as a sentence", () => {
    const markup = draw(FOUND);
    const found = elementOf(markup, "setting-etsy-hero-found");
    expect(found).toContain("marker 412 x 248 px in a 1600 x 2000 setting");
    expect(found).toMatch(/class="[^"]*\bfont-mono\b/);
    expect(elementOf(markup, "setting-etsy-hero-status")).not.toContain(
      "412 x 248",
    );
    expect(draw(UNCHECKED)).not.toContain("setting-etsy-hero-found");
  });

  it("the setting opens full size from its thumbnail", () => {
    const link = tagOf(draw(FOUND), "setting-etsy-hero-image");
    expect(link.startsWith("<a")).toBe(true);
    expect(link).toContain(`href="${URL}"`);
    expect(link).toContain('target="_blank"');
    expect(link).toMatch(/rel="[^"]*noopener/);
  });

  it("the thumbnail keeps the setting's own aspect: it never shrinks in the panel and its image covers it", () => {
    const markup = draw(FOUND);
    const link = tagOf(markup, "setting-etsy-hero-image");
    expect(link).toMatch(/aspect-ratio:\s*1600 \/ 2000/);
    // Sized by its height cap through its width, so the aspect always holds
    // and the thumbnail gives way first on a short screen.
    expect(link).toMatch(
      /width:\s*min\(100%,\s*calc\(min\(17\.5rem,\s*32vh\)\s*\*\s*1600\s*\/\s*2000\)\)/,
    );
    expect(link).toMatch(/class="[^"]*\bshrink-0\b/);
    // Framed as every render is, with the render shadow.
    expect(link).toMatch(/class="[^"]*\bshadow-render\b/);
    const img = elementOf(markup, "setting-etsy-hero-image").match(
      /<img\b[^>]*>/,
    )?.[0];
    expect(img).toMatch(/class="[^"]*\bobject-cover\b/);
  });

  it("look again shows only when the marker was not looked at", () => {
    expect(draw(UNCHECKED)).toContain(
      'data-testid="setting-etsy-hero-look-again"',
    );
    for (const setting of [view(), FOUND]) {
      expect(draw(setting)).not.toContain("setting-etsy-hero-look-again");
    }
  });

  it("while a setting is being queued or looked at again, its button says so and waits", () => {
    // Answers that never come: the moment between the click and the reply.
    page.answer = new Promise(() => {});
    draw(view());
    page.clicks["setting-etsy-hero-make"]?.();
    const make = elementOf(draw(view()), "setting-etsy-hero-make");
    expect(make).toContain("Queuing…");
    expect(make).toMatch(/disabled=""/);

    page.slots = [];
    page.look = new Promise(() => {});
    draw(UNCHECKED);
    page.clicks["setting-etsy-hero-look-again"]?.();
    const look = elementOf(draw(UNCHECKED), "setting-etsy-hero-look-again");
    expect(look).toContain("Looking…");
    expect(look).toMatch(/disabled=""/);
  });

  it("the status region can take focus, for when the button it replaces goes", () => {
    expect(tagOf(draw(view()), "setting-etsy-hero-status")).toMatch(
      /tabindex="-1"/i,
    );
  });

  it("the owner's blocked line ends on a link to where the key goes; a member's has none", () => {
    const line =
      "OpenAI has no API key: add one in Settings → Providers, or pick a Google model.";
    const owner = draw(
      view({
        lines: [view().lines[0], line],
        make: null,
        providers: "/settings#providers",
      }),
    );
    const link = elementOf(owner, "setting-etsy-hero-providers");
    expect(link.startsWith("<a")).toBe(true);
    expect(link).toContain('href="/settings#providers"');
    expect(link).toContain("Open Settings → Providers");
    const member = draw(
      view({
        lines: [
          view().lines[0],
          "You have no access to an OpenAI key; ask Ana, or pick a Google model.",
        ],
        make: null,
      }),
    );
    expect(member).not.toContain("setting-etsy-hero-providers");
  });

  it("the make button carries its price and is gone when the panel offers none", () => {
    const markup = draw(view());
    const make = elementOf(markup, "setting-etsy-hero-make");
    expect(make).toContain("Make the setting");
    // As Tune prices a take: "≈ $0.19–0.27".
    expect(make.replace(/<!-- -->/g, "")).toContain("≈ $0.19–0.27");
    expect(draw(view({ make: null }))).not.toContain("setting-etsy-hero-make");
  });

  it("a price whose two ends round alike is said once", () => {
    const priced = (typical: number, max: number) =>
      elementOf(
        draw(view({ price: { typical, max } })),
        "setting-etsy-hero-make",
      )
        .replace(/<!-- -->/g, "")
        .replace(/<[^>]+>/g, "");
    expect(priced(0.191, 0.194)).toMatch(/≈ \$0\.19$/);
    expect(priced(0.004, 0.004)).toMatch(/≈ \$0\.004$/);
  });

  it("the file holds no raw hex colour", () => {
    const source = readFileSync(
      join(root, "src/components/projects/slot-setting.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('while the mount offers a start or the steps, "Make another setting" steps back to an outline, its price kept', () => {
    const ready: MountView = {
      state: "ready",
      lines: [],
      start: "Mount my product",
      replaces: null,
      cutoutHref: null,
      steps: false,
      making: null,
      front: null,
      light: null,
      nudge: { dx: 0, dy: 0, size: 0 },
      warnings: [],
    };
    const mounted: MountView = {
      ...ready,
      state: "mounted",
      start: null,
      steps: true,
      making: null,
      light: "matched",
    };
    const refused: MountView = { ...ready, state: "refused", start: null };
    const variantOf = (setting: FrameSettingView) =>
      tagOf(draw(setting), "setting-etsy-hero-make").match(
        /data-variant="([^"]+)"/,
      )?.[1];
    for (const mount of [ready, mounted]) {
      const setting = { ...FOUND, mount } as FrameSettingView;
      expect(variantOf(setting)).toBe("outline");
      expect(elementOf(draw(setting), "setting-etsy-hero-make")).toContain(
        "≈ $0.19–0.27",
      );
    }
    for (const setting of [
      FOUND,
      { ...FOUND, mount: refused } as FrameSettingView,
      view(),
    ]) {
      expect(variantOf(setting)).toBe("default");
    }
  });

  it("once mounted, the panel's one picture is the frame's take at its own size, unoutlined, with its caption", () => {
    const TAKE = "https://storage.test/mounts/hero.png";
    const mounted: MountView = {
      state: "mounted",
      lines: ["Your product is mounted: it is this frame's take now."],
      start: null,
      replaces: null,
      cutoutHref: null,
      steps: true,
      making: null,
      front: null,
      light: "matched",
      nudge: { dx: 0, dy: 0, size: 0 },
      warnings: [],
    };
    const markup = draw({
      ...FOUND,
      mount: mounted,
      mountedTake: { url: TAKE, width: 2000, height: 2500 },
    } as FrameSettingView);
    const picture = elementOf(markup, "setting-etsy-hero-image");
    expect(picture).toContain(`href="${TAKE}"`);
    expect(picture).toContain(`src="${TAKE}"`);
    expect(picture).toContain('alt="Your product on the setting"');
    expect(tagOf(markup, "setting-etsy-hero-image")).toContain(
      "aspect-ratio:2000 / 2500",
    );
    // Smaller than the setting, so on a phone the steps show under it; its
    // width still follows from the aspect.
    expect(tagOf(markup, "setting-etsy-hero-image")).toContain(
      "width:min(100%, calc(min(11rem, 22vh) * 2000 / 2500))",
    );
    expect(markup).not.toMatch(/<polygon\b/);
    // Swapped, not added: the setting's own image is not drawn beside it.
    expect(markup).not.toContain(URL);
    expect(markup.match(/<img\b/g)).toHaveLength(1);
    const caption = elementOf(markup, "setting-etsy-hero-caption");
    expect(caption).toContain("Your product on the setting");
    // A caption under a picture, in the serif caption style, not mono.
    const captionClasses = caption.match(/class="([^"]*)"/)?.[1] ?? "";
    expect(captionClasses).toMatch(/\bfont-serif\b/);
    expect(captionClasses).toMatch(/\btext-center\b/);
    expect(captionClasses).toMatch(/\btext-on-surface-mid\b/);
    expect(captionClasses).not.toMatch(/\bfont-mono\b/);

    // The mount section says it is mounted; the marker's finding is not
    // said again above the take. The lines as the panel's words give them:
    // the intro, the finding, the note by the button.
    const said = {
      ...FOUND,
      lines: [
        view().lines[0],
        "Kiln found where your product goes.",
        "The new setting replaces this one.",
      ],
      mountedTake: { url: TAKE, width: 2000, height: 2500 },
    };
    const statusOf = (setting: FrameSettingView) =>
      elementOf(draw(setting), "setting-etsy-hero-status");
    expect(
      statusOf({ ...said, mount: mounted } as FrameSettingView),
    ).not.toContain("Kiln found where your product goes.");
    expect(
      statusOf({
        ...said,
        mount: { ...mounted, state: "ready", steps: false },
      } as FrameSettingView),
    ).toContain("Kiln found where your product goes.");

    // Not mounted (or with no take handed), the setting and its outline.
    for (const setting of [
      { ...FOUND, mount: { ...mounted, state: "ready", steps: false } },
      { ...FOUND, mount: mounted, mountedTake: null },
    ] as FrameSettingView[]) {
      const plain = draw(setting);
      expect(elementOf(plain, "setting-etsy-hero-image")).toContain(
        `src="${URL}"`,
      );
      expect(tagOf(plain, "setting-etsy-hero-image")).toContain(
        "width:min(100%, calc(min(17.5rem, 32vh) * 1600 / 2000))",
      );
      expect(plain).toMatch(/<polygon\b/);
      expect(plain).not.toContain("setting-etsy-hero-caption");
    }
  });

  it("the mount section shows in the found state only, under the setting", () => {
    const mount: MountView = {
      state: "ready",
      lines: [
        "Kiln lays your own photo over the marker at its real size, matches the light and adds a contact shadow. Free.",
      ],
      start: "Mount my product",
      replaces: null,
      cutoutHref: null,
      steps: false,
      making: null,
      front: null,
      light: null,
      nudge: { dx: 0, dy: 0, size: 0 },
      warnings: [],
    };
    const found = draw({ ...FOUND, mount } as FrameSettingView);
    expect(found).toContain('data-testid="mount-etsy-hero-start"');
    expect(found).toContain("Mount my product");
    for (const setting of [view(), UNCHECKED, FOUND]) {
      expect(draw(setting)).not.toContain("mount-etsy-hero-start");
    }
  });

  // The controls of the panel, by their test ids.
  const controls = (markup: string) =>
    [
      ...markup.matchAll(
        /data-testid="((?:setting|mount)-etsy-hero-(?:make|look-again|start|cutout))"/g,
      ),
    ].map((m) => m[1].replace("-etsy-hero", ""));

  it("a generated frame's panel reads as before, whatever its mount or its cut-out", () => {
    const found = { state: "found", asks: true } as const;
    const INTRO =
      "Kiln lays your own photo over the marker at its real size, matches the light and adds a contact shadow. Free.";
    const READY = [INTRO, ["mount-start", "setting-make"]] as const;
    for (const [given, words, offered] of [
      [{}, "Make the setting", ["setting-make"]],
      [{ cutout: "none" }, "Make the setting", ["setting-make"]],
      [{ state: "missing" }, "Make another setting", ["setting-make"]],
      [
        { state: "queued", asks: true },
        "In the queue. You can leave this page.",
        [],
      ],
      [
        { ...found, cutout: "none" },
        "Kiln mounts your product's own photo here once it is cut out. Cut it out on its page; it is free.",
        ["mount-cutout", "setting-make"],
      ],
      [
        { ...found, cutout: "running" },
        "Your product's photo is being cut out. Come back to mount it when it is done.",
        ["mount-cutout", "setting-make"],
      ],
      [
        { ...found, cutout: "failed", reason: "timeout" },
        "this Kiln may be short of memory. Try again on its page.",
        ["mount-cutout", "setting-make"],
      ],
      [
        { ...found, refusal: "angle", camera: "level" },
        `${ANGLE} Make another setting.`,
        ["setting-make"],
      ],
      [found, ...READY],
      [{ ...found, take: "approved" }, ...READY],
      [{ ...found, making: "waiting" }, ...READY],
      [{ ...found, making: "running" }, ...READY],
      [{ ...found, making: "failed" }, ...READY],
    ] as [Given, string, string[]][]) {
      const markup = draw(settingOf({ ...given, button: "setting" }));
      const name = JSON.stringify(given);
      expect(markup, name).toContain(words);
      expect(controls(markup), name).toEqual(offered);
      expect(markup, name).not.toMatch(
        /this scene|another scene|lays your photo on it when it lands/,
      );
    }
  });

  it("an approved frame keeps its photo until the maker mounts the new setting", () => {
    const drawn = (making: Given["making"]) =>
      draw(
        composedFrame({ state: "found", asks: true, take: "approved", making })
          .setting,
      );
    const markup = drawn(null);
    const WORDS =
      "A new setting is ready. Your approved photo stays until you mount the new one.";
    expect(markup.split(WORDS)).toHaveLength(2);
    // Kiln will skip a mount still on its way: the panel reads the same at once.
    for (const making of ["waiting", "running"] as const) {
      expect(drawn(making), making).toBe(markup);
    }
    expect(markup).toContain(
      "It replaces this frame's approved take; you approve the new one.",
    );
    expect(controls(markup)).toEqual(["mount-start", "setting-make"]);
    expect(elementOf(markup, "setting-etsy-hero-make")).toContain(
      "Make another scene",
    );
  });

  it("an approved frame that needs the product's page has the way there, under its sentence", () => {
    const drawn = (given: Given, photo = true) =>
      draw(
        composedFrame({ ...given, take: "approved", photo }, { photo }).setting,
      );
    for (const [markup, href] of [
      [drawn({ cutout: "none" }), `${PRODUCT}#cutout`],
      [drawn({ cutout: "failed" }), `${PRODUCT}#cutout`],
      [drawn({}, false), PRODUCT],
    ]) {
      const way = elementOf(markup, "setting-etsy-hero-product");
      expect(way).toContain("Open the product");
      expect(way).toContain(`href="${href}"`);
      expect(markup.indexOf(way)).toBeGreaterThan(
        markup.indexOf('data-testid="setting-etsy-hero-held"'),
      );
    }
    for (const cutout of ["queued", "running", "off", "done"] as const) {
      expect(drawn({ cutout }), cutout).not.toContain(
        "setting-etsy-hero-product",
      );
    }
  });

  it("opened by its own button it starts at the top, but at the mount when a new setting waits on an approved frame", () => {
    const starts = (setting: FrameSettingView) => {
      page.at = 0;
      renderToStaticMarkup(createElement(SlotSetting, props(setting)));
      const { onOpenAutoFocus, children } = (
        page.content as {
          props: {
            onOpenAutoFocus: (event: Event) => void;
            children: { props: { mountTitle: { current: unknown } } };
          };
        }
      ).props;
      const focus = vi.fn();
      children.props.mountTitle.current = { focus };
      vi.stubGlobal("requestAnimationFrame", () => 0);
      const event = { preventDefault: vi.fn() };
      onOpenAutoFocus(event as unknown as Event);
      vi.unstubAllGlobals();
      expect(event.preventDefault).toHaveBeenCalledTimes(
        focus.mock.calls.length,
      );
      return focus.mock.calls.length === 1 ? "mount" : "top";
    };
    const composed = (given: Given) => composedFrame(given).setting;
    const ready = { state: "found", asks: true } as const;
    expect(starts(composed({ ...ready, take: "approved" }))).toBe("mount");
    for (const setting of [
      composed(ready),
      composed({ ...ready, take: "take" }),
      composed({ ...ready, take: "approved", cutout: "none" }),
      composed({ ...ready, take: "approved", mounted: true }),
      settingOf({ ...ready, take: "approved", button: "setting" }),
    ]) {
      expect(starts(setting)).toBe("top");
    }
  });

  it("while Kiln lays the photo on a composed frame's setting nothing is offered; once it failed, the mount alone", () => {
    const at = (making: Given["making"]) =>
      controls(
        draw(composedFrame({ state: "found", asks: true, making }).setting),
      );
    expect(at("waiting")).toEqual([]);
    expect(at("running")).toEqual([]);
    expect(at("failed")).toEqual(["mount-start"]);
  });
});
