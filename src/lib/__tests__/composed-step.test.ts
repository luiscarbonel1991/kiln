import { describe, expect, it } from "vitest";
import type { SlotView } from "@/domain/plan";
import { composedFooter, composedStep, payOffer } from "@/lib/composed-step";
import type { SettingState } from "@/lib/setting-words";

// A Composed frame's next step, from what the server knows of it: one
// sentence and at most one button in every state, whoever reads it. Every row
// of the two tables, then what may be paid, then the two together.
type State = Parameters<typeof composedStep>[0];

const REVIEW: SlotView = { state: "to-review", failed: false };
const WAITING: SlotView = { state: "queued", failed: false };
const MADE_FOR = "5 x 3 x 0.25 in";
const TAKES = ["none", "take", "approved"] as const;

const done = { state: "done", reason: null } as const;
const cut = (
  state: State["cutout"]["state"],
  reason: string | null = null,
): State["cutout"] => ({ state, reason });

// A photo product, cut out, with no setting and no take.
const state = (over: Partial<State> = {}): State => ({
  reference: true,
  inBatch: false,
  photo: true,
  setting: "none",
  failure: null,
  cutout: done,
  refusal: null,
  size: MADE_FOR,
  mounted: false,
  take: "none",
  view: WAITING,
  ...over,
});

const INTRO = "One generated scene, then your photo goes on it, free.";
const OFF =
  "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on. Set this frame to Generated to make it now.";
const CUT_FIRST =
  "Cut out your product's photo first, on its page; it is free.";
const CUTTING =
  "Your product's photo is being cut out. Come back when it is done.";
const NOT_CUT =
  "Kiln could not cut out your product's photo: it cannot open this photo. On the product's page, replace it with a PNG, JPEG or WebP of at most 8000 px on its longer side, and save.";
const MOUNT =
  "Kiln lays your own photo over the marker at its real size, matches the light and adds a contact shadow. Free.";

const found = (over: Partial<State> = {}) =>
  state({ setting: "found", ...over });

type Row = [
  name: string,
  given: State,
  said: string,
  action: ReturnType<typeof composedStep>["action"],
  approve: boolean,
];

const FOOTER: Row[] = [
  [
    "no reference photo yet",
    state({ reference: false }),
    "It needs one photo of the product first.",
    null,
    false,
  ],
  [
    "the frame's own take is in the queue",
    state({ inBatch: true, view: { ...WAITING, inBatch: true } }),
    "In progress. You can leave this page.",
    null,
    false,
  ],
  [
    "the product is no longer made from a photo",
    state({ photo: false }),
    "Composed needs a product made from a photo; this one has none. Set this frame to Generated, or add a photo on the product's page.",
    "product",
    false,
  ],
  [
    "the setting is queued",
    state({ setting: "queued" }),
    "In the queue. You can leave this page.",
    null,
    false,
  ],
  [
    "the setting is being made",
    state({ setting: "running" }),
    "Making the setting…",
    null,
    false,
  ],
  [
    "the setting is tried once more",
    state({ setting: "retrying" }),
    "The first try failed; Kiln is trying once more.",
    null,
    false,
  ],
  ["cut-outs are off", state({ cutout: cut("off") }), OFF, null, false],
  [
    "never cut out",
    state({ cutout: cut("none") }),
    CUT_FIRST,
    "product",
    false,
  ],
  [
    "waiting to be cut out",
    state({ cutout: cut("queued") }),
    CUTTING,
    "product",
    false,
  ],
  [
    "being cut out",
    state({ cutout: cut("running") }),
    CUTTING,
    "product",
    false,
  ],
  [
    "the cut-out failed",
    state({ cutout: cut("failed", "photo") }),
    NOT_CUT,
    "product",
    false,
  ],
  ["cut out, no setting", state(), INTRO, "make", false],
  [
    "cut out, the setting was canceled",
    state({ setting: "canceled" }),
    INTRO,
    "make",
    false,
  ],
  [
    "the setting failed",
    state({ setting: "failed", failure: "OpenAI answered 503." }),
    "The setting failed. OpenAI answered 503.",
    "make",
    false,
  ],
  [
    "no marker in the setting",
    state({ setting: "missing" }),
    "Kiln could not find the magenta marker in this setting, so it cannot tell where your product goes. Make another one; nothing more is spent until you do.",
    "again",
    false,
  ],
  [
    "more than one marker",
    state({ setting: "ambiguous" }),
    "Kiln found more than one magenta shape here and cannot tell which is your product's place. Make another one.",
    "again",
    false,
  ],
  [
    "the marker is cut off",
    state({ setting: "cut-off" }),
    "The marker runs off the edge of this setting, so your product would not fit in the frame. Make another one.",
    "again",
    false,
  ],
  [
    "Kiln could not look for the marker",
    state({ setting: "unchecked" }),
    "Kiln could not look for the marker this time. Looking again is free.",
    "look",
    false,
  ],
];

const FOUND: Row[] = [
  ["cut-outs are off", found({ cutout: cut("off") }), OFF, null, false],
  [
    "never cut out",
    found({ cutout: cut("none") }),
    CUT_FIRST,
    "product",
    false,
  ],
  [
    "waiting to be cut out",
    found({ cutout: cut("queued") }),
    CUTTING,
    "product",
    false,
  ],
  [
    "being cut out",
    found({ cutout: cut("running") }),
    CUTTING,
    "product",
    false,
  ],
  [
    "the cut-out failed",
    found({ cutout: cut("failed", "photo") }),
    NOT_CUT,
    "product",
    false,
  ],
  [
    "refused: seen from an angle",
    found({ refusal: "angle" }),
    "Kiln sees this marker from an angle, and your photo was taken from the front, so it would not sit right. Set the camera to eye level, then make another setting.",
    "again",
    false,
  ],
  [
    "refused: another shape",
    found({ refusal: "shape" }),
    `The marker came out a different shape from your product (${MADE_FOR}), so your product would not fit it. Make another setting.`,
    "again",
    false,
  ],
  [
    "refused: the size changed",
    found({ refusal: "size" }),
    "Your product's size changed since this setting was made; make another setting.",
    "again",
    false,
  ],
  ["ready, no take yet", found(), MOUNT, "mount", false],
  [
    "ready, over a take to review",
    found({ take: "take", view: REVIEW }),
    `${MOUNT} It replaces this frame's take.`,
    "mount",
    true,
  ],
  [
    "mounted, to review",
    found({ mounted: true, take: "take", view: REVIEW }),
    "Your product is mounted: it is this frame's take now.",
    "again",
    true,
  ],
];

describe("a composed frame's next step", () => {
  it.each(FOOTER)("%s", (_name, given, said, action, approve) => {
    const step = composedStep(given);
    expect(step.lines.join(" ")).toBe(said);
    expect(step.action).toBe(action);
    expect(step.approve).toBe(approve);
  });

  it.each(FOUND)("marker found, %s", (_name, given, said, action, approve) => {
    const step = composedStep(given);
    expect(step.lines.join(" ")).toBe(said);
    expect(step.action).toBe(action);
    expect(step.approve).toBe(approve);
  });

  it("the first row that applies wins", () => {
    const firstOf = (over: Partial<State>) => {
      const { lines, action } = composedStep(state(over));
      return [lines.join(" "), action];
    };
    const said = (i: number) => [FOOTER[i][2], FOOTER[i][3]];
    // No reference photo, before everything.
    expect(
      firstOf({
        reference: false,
        inBatch: true,
        photo: false,
        setting: "running",
        cutout: cut("off"),
      }),
    ).toEqual(said(0));
    // The take in the queue, before a product with no photo or a setting.
    expect(
      firstOf({ inBatch: true, photo: false, setting: "running" }),
    ).toEqual(said(1));
    // A product with no photo, before a setting on its way or found.
    for (const setting of ["running", "found", "unchecked"] as const) {
      expect(firstOf({ photo: false, setting, cutout: cut("off") })).toEqual(
        said(2),
      );
    }
    // A setting on its way, before the cut-out it may still need.
    for (const s of ["off", "none", "running", "failed"] as const) {
      expect(firstOf({ setting: "running", cutout: cut(s) })).toEqual(said(4));
    }
    // The cut-out, before any setting that did not work, and before a found
    // marker's own refusal or mount.
    for (const setting of ["failed", "missing", "unchecked"] as const) {
      expect(firstOf({ setting, cutout: cut("none") })).toEqual(said(7));
    }
    expect(
      firstOf({ setting: "found", cutout: cut("none"), refusal: "angle" }),
    ).toEqual(said(7));
    expect(
      firstOf({ setting: "found", refusal: "size", mounted: true }),
    ).toEqual([FOUND[7][2], "again"]);
  });

  it("a drawn take still to review keeps its approval beside the step; a test take has none", () => {
    for (const [name, given, , action] of FOOTER.filter(
      ([, g]) => g.reference && !g.inBatch,
    )) {
      const taken = { ...given, take: "take" as const, view: REVIEW };
      expect(composedStep(taken), name).toMatchObject({
        action,
        approve: true,
      });
      expect(
        composedStep({ ...taken, view: { ...REVIEW, test: true } }),
        name,
      ).toMatchObject({ action, approve: false });
    }
  });

  it("an approved or delivered frame has no step", () => {
    for (const view of [
      { state: "approved", failed: false },
      { state: "delivered", failed: false },
    ] as SlotView[]) {
      for (const [name, given] of [...FOOTER, ...FOUND]) {
        if (given.inBatch) continue;
        const { action, approve } = composedStep({
          ...given,
          reference: true,
          take: "approved",
          view,
        });
        expect([action, approve], name).toEqual([null, false]);
      }
    }
  });

  // Every state the frame can be in, together.
  const SETTINGS: SettingState[] = [
    "none",
    "queued",
    "running",
    "retrying",
    "found",
    "missing",
    "ambiguous",
    "cut-off",
    "unchecked",
    "failed",
    "canceled",
  ];
  const CUTOUTS = [
    "off",
    "none",
    "queued",
    "running",
    "done",
    "failed",
  ] as const;
  const every = function* (): Generator<State> {
    for (const reference of [true, false])
      for (const inBatch of [true, false])
        for (const photo of [true, false])
          for (const setting of SETTINGS)
            for (const cutout of CUTOUTS)
              for (const refusal of [null, "angle", "shape", "size"] as const)
                for (const mounted of [true, false])
                  for (const take of TAKES)
                    yield state({
                      reference,
                      inBatch,
                      photo,
                      setting,
                      cutout: cut(cutout, cutout === "failed" ? "other" : null),
                      refusal,
                      mounted,
                      take,
                      view: {
                        state:
                          take === "none"
                            ? "queued"
                            : take === "take"
                              ? "to-review"
                              : "approved",
                        failed: false,
                        ...(inBatch ? { inBatch } : {}),
                      },
                    });
  };

  it("no state offers a drawn take, and none leaves the maker without a word or a button", () => {
    const actions = new Set<unknown>();
    for (const given of every()) {
      const step = composedStep(given);
      actions.add(step.action);
      if (given.take !== "approved") {
        expect(
          step.lines.join(" ").length > 0 || step.action !== null,
          JSON.stringify(given),
        ).toBe(true);
      }
    }
    expect([...actions].sort()).toEqual(
      [null, "again", "look", "make", "mount", "product"].sort(),
    );
  });

  it("no paid action before the cut-out is done", () => {
    for (const given of every()) {
      const { action } = composedStep(given);
      if (action === "make" || action === "again") {
        expect(given, JSON.stringify(given)).toMatchObject({
          cutout: { state: "done" },
          photo: true,
          reference: true,
          inBatch: false,
        });
      }
    }
  });
});

const QUOTE = { typicalMicros: 117_000, maxMicros: 127_000 };
const PRICE = { typical: 0.117, max: 0.127 };
type Pay = Parameters<typeof payOffer>[0];
const ask = (over: Partial<Pay> = {}): Pay => ({
  quote: QUOTE,
  blocked: null,
  fits: () => true,
  ask: null,
  ...over,
});
const RETIRED =
  "This frame's model cannot make a setting now; pick another under Model.";
const OWNER_LINE = "OpenAI has no key: add one in Settings → Providers.";
const MEMBER_LINE = "You have no access to an OpenAI key; ask Ana.";
const OWNER_REJECTED =
  "OpenAI rejected the API key on its last call: replace it in Settings → Providers";
const MEMBER_REJECTED =
  "OpenAI rejected the studio's key on its last call; ask Ana.";

describe("whether a paid button can run", () => {
  it.each<[string, Partial<Pay>, ReturnType<typeof payOffer>]>([
    ["the key works and it fits, the owner", {}, { price: PRICE }],
    ["the key works and it fits, a member", { ask: "Ana" }, { price: PRICE }],
    [
      "no key, the owner",
      { blocked: OWNER_LINE },
      { refusal: OWNER_LINE, providers: true },
    ],
    [
      "no key, a member",
      { blocked: MEMBER_LINE, ask: "Ana" },
      { refusal: MEMBER_LINE, providers: false },
    ],
    [
      "a rejected key, the owner",
      { blocked: OWNER_REJECTED },
      { refusal: OWNER_REJECTED, providers: true },
    ],
    [
      "a rejected key, a member",
      { blocked: MEMBER_REJECTED, ask: "Ana" },
      { refusal: MEMBER_REJECTED, providers: false },
    ],
    [
      "over the month's limit, the owner",
      { fits: () => false },
      {
        refusal:
          "It could cost up to $0.13, over what is left of this month's limit. A cheaper model may fit.",
        providers: false,
      },
    ],
    [
      "over the month's limit, a member",
      { fits: () => false, ask: "Ana" },
      { refusal: "Over this month's limit: ask Ana.", providers: false },
    ],
    [
      "no price or a retired model, the owner",
      { quote: { refusal: RETIRED } },
      { refusal: RETIRED, providers: false },
    ],
    [
      "no price or a retired model, a member",
      { quote: { refusal: RETIRED }, ask: "Ana" },
      { refusal: RETIRED, providers: false },
    ],
    // A mock run blocks no provider and counts nothing.
    [
      "a mock run, the owner",
      { blocked: null, fits: () => true },
      { price: PRICE },
    ],
    [
      "a mock run, a member",
      { blocked: null, fits: () => true, ask: "Ana" },
      { price: PRICE },
    ],
  ])("%s", (_name, over, answer) => {
    expect(payOffer(ask(over))).toEqual(answer);
  });

  it("the month is asked about the most it may cost", () => {
    const asked: number[] = [];
    payOffer(
      ask({
        fits: (micros: number) => {
          asked.push(micros);
          return true;
        },
      }),
    );
    expect(asked).toEqual([QUOTE.maxMicros]);
  });

  it("a member reads no amount and no link", () => {
    for (const over of [
      { blocked: MEMBER_LINE },
      { blocked: MEMBER_REJECTED },
      { fits: () => false },
      { quote: { refusal: RETIRED } },
    ]) {
      const answer = payOffer(ask({ ...over, ask: "Ana" }));
      expect(answer).toMatchObject({
        refusal: expect.any(String),
        providers: false,
      });
      expect(JSON.stringify(answer)).not.toMatch(/\$|Settings/);
    }
  });
});

describe("a composed frame's footer", () => {
  const NO_KEY = { refusal: OWNER_LINE, providers: true };

  it("a paid step shows its price", () => {
    for (const given of [
      state(),
      state({ setting: "failed", failure: "OpenAI answered 503." }),
      state({ setting: "missing" }),
      found({ refusal: "angle" }),
      found({ mounted: true, take: "take", view: REVIEW }),
    ]) {
      const step = composedStep(given);
      expect(composedFooter(step, { price: PRICE })).toMatchObject({
        lines: step.lines,
        action: step.action,
        approve: step.approve,
        price: PRICE,
        refusal: null,
        providers: false,
      });
    }
  });

  it("a paid step that cannot run loses its button and keeps the state's sentence", () => {
    for (const given of [
      state(),
      state({ setting: "cut-off" }),
      found({ mounted: true, take: "take", view: REVIEW }),
    ]) {
      const step = composedStep(given);
      expect(composedFooter(step, NO_KEY)).toMatchObject({
        lines: step.lines,
        action: null,
        approve: step.approve,
        price: null,
        refusal: OWNER_LINE,
        providers: true,
      });
    }
  });

  it("a free step needs no key, no price and no room in the month", () => {
    for (const given of [
      found(),
      state({ setting: "unchecked" }),
      state({ cutout: cut("none") }),
      state({ photo: false }),
      state({ setting: "running" }),
      state({ view: { state: "approved", failed: false }, take: "approved" }),
    ]) {
      const step = composedStep(given);
      for (const pay of [NO_KEY, { price: PRICE }]) {
        expect(composedFooter(step, pay)).toMatchObject({
          lines: step.lines,
          action: step.action,
          price: null,
          refusal: null,
          providers: false,
        });
      }
    }
  });
});
