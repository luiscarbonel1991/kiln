import { describe, expect, it } from "vitest";
import type { ProviderNote } from "@/components/models/model-choice";
import { readableFailure } from "@/domain/queue";
import type { SceneMarker } from "@/domain/scene-marker";
import { providerBlock } from "@/lib/provider-block";
import { failureForReader } from "@/lib/provider-key-words";
import {
  type FrameSettingView,
  SETTING_BUTTON,
  SETTING_INTRO,
  SETTING_TITLE,
  type SettingState,
  settingPanel,
  settingState,
} from "@/lib/setting-words";

const ASKED = {
  colour: "#ff00ff",
  colourName: "magenta",
  size: { w: 5, h: 3, d: 0.25, unit: "in" },
  shape: "rounded rectangle plaque",
  view: "front",
  camera: "eye",
  distance: "medium",
  place: "beside a front door",
} as const;
const CORNERS: Record<"tl" | "tr" | "br" | "bl", [number, number]> = {
  tl: [600, 700],
  tr: [1011, 700],
  br: [1011, 947],
  bl: [600, 947],
};

function marker(status: SceneMarker["status"]): SceneMarker {
  return {
    v: 1,
    finder: "colour-1",
    status,
    asked: ASKED,
    scene: { width: 1600, height: 2000 },
    ...(status === "found"
      ? {
          found: {
            box: { x: 600, y: 700, w: 412, h: 248 },
            corners: CORNERS,
            areaPx: 102_176,
            fill: 1,
            maskUrl: "https://storage.test/masks/secret-mask.png",
            pxPerUnit: 82.4,
            aspect: { asked: 5 / 3, seen: 412 / 248 },
          },
        }
      : {}),
    others: status === "ambiguous" ? 1 : 0,
    ...(status === "unchecked" ? { why: "timeout" } : {}),
    checkedAt: "2026-12-12T10:00:00.000Z",
  } as unknown as SceneMarker;
}

const URL = "https://storage.test/settings/hero.png";
const PRICE = { typical: 0.19, max: 0.27 };
const SIZE = "5 x 3 in";
const SIZE_LINE = "marker 5 x 3 in · facing the camera";
const OWNER = null;
const MEMBER = "Ana";
const READERS = [
  ["owner", OWNER],
  ["member", MEMBER],
] as const;

const panel = (
  over: Partial<Parameters<typeof settingPanel>[0]> & { state: SettingState },
) =>
  settingPanel({
    marker: null,
    url: null,
    failure: null,
    blocked: null,
    size: SIZE,
    price: PRICE,
    ended: null,
    ...over,
  });

// What the panel says beyond its standing intro and the replace note.
const said = (view: FrameSettingView) =>
  view.lines.filter(
    (l: string) =>
      l !== SETTING_INTRO && l !== "The new setting replaces this one.",
  );

const notes = (openai: Partial<ProviderNote>): ProviderNote[] => [
  { provider: "openai", keyPresent: true, lastError: null, ...openai },
  { provider: "google", keyPresent: true, lastError: null },
];

describe("the setting's words", () => {
  it("the panel's title and intro are the spec's", () => {
    expect(SETTING_TITLE).toBe("The setting alone");
    expect(SETTING_INTRO).toBe(
      "The place alone, at your product's real size: a blank magenta marker stands where the product goes. The setting is never delivered.",
    );
  });

  it("each state's button reads as the spec says", () => {
    expect(SETTING_BUTTON).toEqual({
      none: "Setting only",
      canceled: "Setting only",
      queued: "Setting · queued",
      running: "Setting · making…",
      retrying: "Setting · trying again…",
      found: "Setting · marker found",
      missing: "Setting · no clear marker",
      ambiguous: "Setting · no clear marker",
      "cut-off": "Setting · no clear marker",
      unchecked: "Setting · not looked at",
      failed: "Setting · failed",
    });
    for (const state of Object.keys(SETTING_BUTTON) as SettingState[]) {
      const view = panel({
        state,
        marker: [
          "found",
          "missing",
          "ambiguous",
          "cut-off",
          "unchecked",
        ].includes(state)
          ? marker(state as SceneMarker["status"])
          : null,
        url: URL,
        failure: state === "failed" ? "OpenAI answered 503" : null,
      });
      expect(view.state).toBe(state);
      expect(view.button).toBe(SETTING_BUTTON[state]);
    }
  });

  it("a setting's state follows its latest job, with the attempt rule of a frame, and its marker", () => {
    expect(settingState(null, null)).toBe("none");
    expect(settingState({ status: "queued", attempt: 0 }, null)).toBe("queued");
    expect(settingState({ status: "running", attempt: 1 }, null)).toBe(
      "running",
    );
    expect(settingState({ status: "queued", attempt: 1 }, null)).toBe(
      "retrying",
    );
    expect(settingState({ status: "running", attempt: 2 }, null)).toBe(
      "retrying",
    );
    expect(settingState({ status: "failed", attempt: 2 }, null)).toBe("failed");
    expect(settingState({ status: "canceled", attempt: 0 }, null)).toBe(
      "canceled",
    );
    for (const status of [
      "found",
      "missing",
      "ambiguous",
      "cut-off",
      "unchecked",
    ] as const) {
      expect(settingState({ status: "done", attempt: 1 }, marker(status))).toBe(
        status,
      );
    }
    // A finished setting whose record no longer reads was not looked at.
    expect(settingState({ status: "done", attempt: 1 }, null)).toBe(
      "unchecked",
    );
  });
});

describe("the panel, state by reader", () => {
  it("none, provider usable: the intro, the size line and the priced button, the same for both", () => {
    const views = READERS.map(() => panel({ state: "none" }));
    for (const view of views) {
      expect(said(view)).toEqual([]);
      expect(view.sizeLine).toBe(SIZE_LINE);
      expect(view.foundLine).toBeNull();
      expect(view.make).toBe("Make the setting");
      expect(view.price).toEqual(PRICE);
      expect(view.image).toBeNull();
      expect(view.outline).toBeNull();
      expect(view.lookAgain).toBe(false);
      expect(view.replaces).toBe(false);
    }
    expect(views[0]).toEqual(views[1]);
  });

  it("only the owner reading a blocked provider is handed where its key goes", () => {
    const blocked = providerBlock(
      notes({ keyPresent: false }),
      "openai",
      "live",
      OWNER,
    );
    expect(panel({ state: "none", blocked, owner: true }).providers).toBe(
      "/settings#providers",
    );
    expect(
      panel({ state: "none", blocked, owner: false }).providers,
    ).toBeNull();
    expect(
      panel({ state: "none", blocked: null, owner: true }).providers,
    ).toBeNull();
    // A setting on its way has no block to fix.
    expect(
      panel({ state: "queued", blocked, owner: true }).providers,
    ).toBeNull();
  });

  it("failed with the frame's provider blocked: the failure, then the block, the owner's way to the keys, and no paid button", () => {
    const failure = "OpenAI answered 503.";
    for (const [who, ask] of READERS) {
      const blocked = providerBlock(
        notes({ keyPresent: false }),
        "openai",
        "live",
        ask,
      );
      const view = panel({
        state: "failed",
        failure,
        blocked,
        owner: who === "owner",
      });
      expect(said(view)).toEqual(["The setting failed.", failure, blocked]);
      expect(view.make).toBeNull();
      expect(view.replaces).toBe(false);
      expect(view.providers).toBe(
        who === "owner" ? "/settings#providers" : null,
      );
    }
  });

  it("a landed setting with the frame's provider blocked keeps its image and sentence, offers no paid button, and still a free look when not looked at", () => {
    const blocked = providerBlock(
      notes({ keyPresent: false }),
      "openai",
      "live",
      OWNER,
    );
    const found = panel({
      state: "found",
      marker: marker("found"),
      url: URL,
      blocked,
      owner: true,
    });
    expect(said(found)).toEqual([
      "Kiln found where your product goes.",
      blocked,
    ]);
    expect(found.image?.url).toBe(URL);
    expect(found.outline).toEqual(CORNERS);
    expect(found.make).toBeNull();
    expect(found.replaces).toBe(false);
    expect(found.lines).not.toContain("The new setting replaces this one.");
    expect(found.providers).toBe("/settings#providers");

    const unchecked = panel({
      state: "unchecked",
      marker: marker("unchecked"),
      url: URL,
      blocked,
    });
    expect(unchecked.make).toBeNull();
    expect(unchecked.lookAgain).toBe(true);
  });

  it("the size line names where the setting stands, when its direction names a place", () => {
    expect(
      panel({ state: "none", place: "beside a front door" }).sizeLine,
    ).toBe(`${SIZE_LINE} · beside a front door`);
    expect(panel({ state: "none", place: null }).sizeLine).toBe(SIZE_LINE);
  });

  it("none, live, the frame's provider has no key in reach: the owner reads where to add one, a member whom to ask; no button", () => {
    const expected = {
      owner:
        "OpenAI has no API key: add one in Settings → Providers, or pick a Google model.",
      member:
        "You have no access to an OpenAI key; ask Ana, or pick a Google model.",
    };
    for (const [who, ask] of READERS) {
      const blocked = providerBlock(
        notes({ keyPresent: false }),
        "openai",
        "live",
        ask,
      );
      expect(blocked).toBe(expected[who]);
      const view = panel({ state: "none", blocked });
      expect(said(view)).toEqual([expected[who]]);
      expect(view.make).toBeNull();
    }
    // With no usable key for the other provider, the sentence ends there.
    expect(
      providerBlock(
        [
          { provider: "openai", keyPresent: false, lastError: null },
          { provider: "google", keyPresent: false, lastError: null },
        ],
        "openai",
        "live",
        OWNER,
      ),
    ).toBe("OpenAI has no API key: add one in Settings → Providers.");
  });

  it("none, live, the key was rejected on its last call: each reader's words, no button", () => {
    const expected = {
      owner:
        "OpenAI rejected the API key on its last call: replace it in Settings → Providers, or pick a Google model.",
      member:
        "OpenAI rejected the studio's key on its last call; ask Ana, or pick a Google model.",
    };
    for (const [who, ask] of READERS) {
      const blocked = providerBlock(
        notes({ keyRejected: true }),
        "openai",
        "live",
        ask,
      );
      expect(blocked).toBe(expected[who]);
      const view = panel({ state: "none", blocked });
      expect(said(view)).toEqual([expected[who]]);
      expect(view.make).toBeNull();
    }
    // A key the owner gave the member names it.
    expect(
      providerBlock(
        notes({ keyRejected: true, given: true }),
        "openai",
        "live",
        MEMBER,
      ),
    ).toBe(
      "OpenAI rejected the key Ana gave you on its last call; ask Ana, or pick a Google model.",
    );
  });

  it("queued on its first try: in the queue, the same for both", () => {
    for (const _ of READERS) {
      const view = panel({ state: "queued" });
      expect(said(view)).toEqual(["In the queue. You can leave this page."]);
      expect(view.make).toBeNull();
    }
  });

  it("running on its first try: making the setting, the same for both", () => {
    for (const _ of READERS) {
      const view = panel({ state: "running" });
      expect(said(view)).toEqual(["Making the setting…"]);
      expect(view.make).toBeNull();
    }
  });

  it("queued or running after a failed try: trying once more, the same for both", () => {
    for (const _ of READERS) {
      const view = panel({ state: "retrying" });
      expect(said(view)).toEqual([
        "The first try failed; Kiln is trying once more.",
      ]);
      expect(view.make).toBeNull();
    }
  });

  it("found: the thumbnail with its outline, where the product goes in pixels, and another setting that replaces it", () => {
    for (const _ of READERS) {
      const view = panel({ state: "found", marker: marker("found"), url: URL });
      expect(said(view)).toEqual(["Kiln found where your product goes."]);
      // The measurement is its own line, drawn as a measurement.
      expect(view.foundLine).toBe(
        "marker 412 x 248 px in a 1600 x 2000 setting",
      );
      expect(view.image).toEqual({ url: URL, width: 1600, height: 2000 });
      expect(view.outline).toEqual(CORNERS);
      expect(view.make).toBe("Make another setting");
      expect(view.price).toEqual(PRICE);
      expect(view.replaces).toBe(true);
      expect(view.lookAgain).toBe(false);
    }
  });

  it("missing: the thumbnail and what to do, with a button", () => {
    for (const _ of READERS) {
      const view = panel({
        state: "missing",
        marker: marker("missing"),
        url: URL,
      });
      expect(said(view)).toEqual([
        "Kiln could not find the magenta marker in this setting, so it cannot tell where your product goes. Make another one; nothing more is spent until you do.",
      ]);
      expect(view.image?.url).toBe(URL);
      expect(view.outline).toBeNull();
      expect(view.make).not.toBeNull();
      expect(view.lookAgain).toBe(false);
    }
  });

  it("ambiguous: more than one magenta shape, with a button", () => {
    for (const _ of READERS) {
      const view = panel({
        state: "ambiguous",
        marker: marker("ambiguous"),
        url: URL,
      });
      expect(said(view)).toEqual([
        "Kiln found more than one magenta shape here and cannot tell which is your product's place. Make another one.",
      ]);
      expect(view.image?.url).toBe(URL);
      expect(view.outline).toBeNull();
      expect(view.make).not.toBeNull();
    }
  });

  it("cut-off: the marker runs off the edge, with a button", () => {
    for (const _ of READERS) {
      const view = panel({
        state: "cut-off",
        marker: marker("cut-off"),
        url: URL,
      });
      expect(said(view)).toEqual([
        "The marker runs off the edge of this setting, so your product would not fit in the frame. Make another one.",
      ]);
      expect(view.image?.url).toBe(URL);
      expect(view.make).not.toBeNull();
    }
  });

  it("unchecked: looking again is free, beside the button", () => {
    for (const _ of READERS) {
      const view = panel({
        state: "unchecked",
        marker: marker("unchecked"),
        url: URL,
      });
      expect(said(view)).toEqual([
        "Kiln could not look for the marker this time. Looking again is free.",
      ]);
      expect(view.image?.url).toBe(URL);
      expect(view.lookAgain).toBe(true);
      expect(view.make).not.toBeNull();
    }
  });

  it("failed after the provider answered: the failure as each reader reads it, with a button", () => {
    const stored = "OpenAI rejected the API key (401).";
    const lines: string[] = [];
    for (const [, ask] of READERS) {
      const failure = failureForReader(
        readableFailure(stored, "openai"),
        "openai",
        ask,
      );
      const view = panel({ state: "failed", failure });
      expect(said(view)).toEqual(["The setting failed.", failure]);
      expect(view.make).not.toBeNull();
      lines.push(said(view)[1]);
    }
    expect(lines[0]).not.toBe(lines[1]);
    expect(lines[1]).toContain("ask Ana");
  });

  it("failed with no sentence of its own: the setting failed, and nothing is made up", () => {
    const view = panel({ state: "failed", failure: null });
    expect(said(view)).toEqual(["The setting failed."]);
    expect(view.make).not.toBeNull();
  });

  it("failed with no answer: it may have been charged, the same for both", () => {
    const failure =
      "The call got no answer (Request timed out.); it may have been charged, so it was not retried.";
    for (const _ of READERS) {
      const view = panel({ state: "failed", failure });
      expect(said(view)).toEqual(["The setting failed.", failure]);
      expect(view.make).not.toBeNull();
    }
  });

  it("failed before the call: the stored sentence, as the board shows a frame's", () => {
    for (const failure of [
      "This month's spending cap was reached.",
      "Not run: the person who queued it has no OpenAI key they can use now, so nothing was spent.",
      "Not run: the person who queued it is no longer on the team, so nothing was spent.",
    ]) {
      for (const [, ask] of READERS) {
        const read = failureForReader(failure, "openai", ask);
        const view = panel({ state: "failed", failure: read });
        expect(said(view)).toEqual(["The setting failed.", read]);
      }
    }
  });

  it("canceled: nothing was spent, with a button", () => {
    for (const _ of READERS) {
      const view = panel({ state: "canceled" });
      expect(said(view)).toEqual([
        "The setting was canceled before it started; nothing was spent.",
      ]);
      expect(view.make).toBe("Make the setting");
      expect(view.button).toBe("Setting only");
    }
  });

  it("mock mode: as the live rows, with no block and the price as Tune shows it", () => {
    for (const [, ask] of READERS) {
      const blocked = providerBlock(
        notes({ keyPresent: false }),
        "openai",
        "mock",
        ask,
      );
      expect(blocked).toBeNull();
      const view = panel({ state: "none", blocked, price: PRICE });
      expect(said(view)).toEqual([]);
      expect(view.make).toBe("Make the setting");
      expect(view.price).toEqual(PRICE);
    }
  });

  it("what the browser is handed holds no mask address", () => {
    const view = panel({ state: "found", marker: marker("found"), url: URL });
    const sent = JSON.stringify(view);
    expect(sent).not.toContain("masks/");
    expect(sent).not.toContain("secret-mask");
    expect(Object.keys(view).sort()).toEqual(
      [
        "state",
        "ahead",
        "button",
        "lines",
        "sizeLine",
        "foundLine",
        "image",
        "outline",
        "price",
        "make",
        "replaces",
        "lookAgain",
        "providers",
        "mounts",
        "ended",
      ].sort(),
    );
  });
});

describe("before spending, for a product made from a photo", () => {
  const CAMERA =
    "Seen from above, your front photo may not sit right in this setting; set the camera to eye level.";
  const ONE_K =
    "This model makes the setting at 1K; your product will be sharper on a 2K model.";
  const LANDED_STATES = [
    "found",
    "missing",
    "ambiguous",
    "cut-off",
    "unchecked",
  ] as const;

  // The panel's input with the photo product's facts; passed as a value, so
  // the new fields ride along with the old ones.
  const photoPanel = (
    state: SettingState,
    facts: {
      photo: boolean;
      cameraAbove: boolean;
      nextAbove?: boolean;
      oneK: boolean;
    },
    over: Partial<Parameters<typeof settingPanel>[0]> = {},
  ) => {
    const input = {
      state,
      marker: (LANDED_STATES as readonly string[]).includes(state)
        ? marker(state as SceneMarker["status"])
        : null,
      url: (LANDED_STATES as readonly string[]).includes(state) ? URL : null,
      failure: state === "failed" ? "OpenAI answered 503" : null,
      blocked: null,
      size: SIZE,
      price: PRICE,
      ended: null,
      ...facts,
      ...over,
    };
    return settingPanel(input);
  };

  it("a photo product's panel adds the camera line when the stop is above, the 1K line when the model makes 1K, in none and landed only", () => {
    for (const state of ["none", ...LANDED_STATES] as const) {
      const both = photoPanel(state, {
        photo: true,
        cameraAbove: true,
        oneK: true,
      });
      expect(both.lines).toContain(CAMERA);
      expect(both.lines).toContain(ONE_K);
      expect(
        photoPanel(state, { photo: true, cameraAbove: true, oneK: false })
          .lines,
      ).toEqual(expect.arrayContaining([CAMERA]));
      expect(
        photoPanel(state, { photo: true, cameraAbove: true, oneK: false })
          .lines,
      ).not.toContain(ONE_K);
      expect(
        photoPanel(state, { photo: true, cameraAbove: false, oneK: true })
          .lines,
      ).not.toContain(CAMERA);
      const neither = photoPanel(state, {
        photo: true,
        cameraAbove: false,
        oneK: false,
      });
      expect(neither.lines).not.toContain(CAMERA);
      expect(neither.lines).not.toContain(ONE_K);
      // The make button and its price are as they were.
      const plain = panel({
        state,
        marker:
          both.state === "none" ? null : marker(state as SceneMarker["status"]),
        url: state === "none" ? null : URL,
      });
      expect(both.make).toBe(plain.make);
      expect(both.price).toEqual(plain.price);
    }
    // Never while one is on its way.
    for (const state of ["queued", "running", "retrying"] as const) {
      const waiting = photoPanel(state, {
        photo: true,
        cameraAbove: true,
        oneK: true,
      });
      expect(waiting.lines).not.toContain(CAMERA);
      expect(waiting.lines).not.toContain(ONE_K);
    }
  });

  it("what a new setting is warned of is the frame's camera and model now, in every state that offers one", () => {
    const { ahead, make } = photoPanel("none", {
      photo: true,
      cameraAbove: true,
      nextAbove: true,
      oneK: true,
    });
    expect(make).not.toBeNull();
    expect(ahead).toEqual([CAMERA, ONE_K]);
    for (const state of [...LANDED_STATES, "failed", "canceled"] as const) {
      // Asked from above, and the camera turned to eye level since.
      const turned = photoPanel(state, {
        photo: true,
        cameraAbove: true,
        nextAbove: false,
        oneK: false,
      });
      expect(turned.ahead, state).toEqual([]);
      // The other way round: what is said of the landed one does not change.
      const above = photoPanel(state, {
        photo: true,
        cameraAbove: false,
        nextAbove: true,
        oneK: true,
      });
      expect(above.make, state).not.toBeNull();
      expect(above.ahead, state).toEqual([CAMERA, ONE_K]);
      expect(above.lines, state).not.toContain(CAMERA);
    }
    for (const state of ["queued", "running", "retrying"] as const) {
      const facts = { photo: true, cameraAbove: true, nextAbove: true };
      expect(photoPanel(state, { ...facts, oneK: true }).ahead).toEqual([]);
    }
    const drawn = { photo: false, cameraAbove: true, nextAbove: true };
    expect(photoPanel("failed", { ...drawn, oneK: true }).ahead).toEqual([]);
  });

  it("a product not from a photo adds neither", () => {
    for (const state of ["none", ...LANDED_STATES] as const) {
      const view = photoPanel(state, {
        photo: false,
        cameraAbove: true,
        oneK: true,
      });
      expect(view.lines).not.toContain(CAMERA);
      expect(view.lines).not.toContain(ONE_K);
    }
  });

  it("a blocked provider still drops the button, apart from these lines", () => {
    const blocked = providerBlock(
      notes({ keyPresent: false }),
      "openai",
      "live",
      null,
    );
    expect(blocked).not.toBeNull();
    for (const state of ["none", "found"] as const) {
      const view = photoPanel(
        state,
        { photo: true, cameraAbove: true, oneK: true },
        { blocked },
      );
      expect(view.make).toBeNull();
      expect(view.lines).toContain(blocked);
      expect(view.lines).toContain(CAMERA);
      expect(view.lines).toContain(ONE_K);
    }
  });
});
