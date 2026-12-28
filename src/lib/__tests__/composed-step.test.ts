import { describe, expect, it } from "vitest";
import type { SlotView } from "@/domain/plan";
import {
  ANGLE,
  CUTOUTS,
  composedFrame,
  footOffers,
  type Given,
  givenOf,
  LAYING,
  MOUNTED,
  NO_KEY,
  PRICE,
  PROMISE,
  panelOffers,
  REPLACED,
  REPLACES,
  ROWS,
  settingOf,
  viewOf,
  WAITS,
} from "@/lib/__tests__/fixtures/composed-frame";
import type { composedPanel } from "@/lib/composed-step";

// A Composed frame's next step, from what the board knows of it: one sentence
// and at most one button for each state, whoever reads it; what may be paid;
// and its "Empty scene" panel, which offers what the foot offers.
type Over = Partial<Parameters<typeof composedPanel>[0]>;

const foot = (given: Given, over: Over = {}) => {
  const frame = composedFrame(given, over);
  return {
    ...frame.footer,
    said: frame.footer.lines.join(" "),
    offers: footOffers(frame),
  };
};
const REVIEW: SlotView = { state: "to-review", failed: false };
const APPROVED: SlotView = { state: "approved", failed: false };

const NO_REFERENCE = "It needs one photo of the product first.";
const OWN_TAKE = "In progress. You can leave this page.";
const NO_PHOTO =
  "Set this frame to Generated, or add a photo on the product's page.";

describe("a composed frame's next step", () => {
  it.each(ROWS)("$name", ({ given, said, offer, fails }) => {
    const step = foot(given);
    expect(step.said).toBe(said);
    expect(step.offers).toEqual(offer ? [offer] : []);
    expect(step.failed === true).toBe(fails === true);
  });

  it("what is missing for any take, or the frame's own take, is said as before", () => {
    expect(foot({}, { reference: false })).toMatchObject({
      said: NO_REFERENCE,
      action: null,
    });
    expect(foot({}, { inBatch: true })).toMatchObject({
      said: OWN_TAKE,
      action: null,
    });
    expect(foot({ photo: false })).toMatchObject({
      said: NO_PHOTO,
      action: "product",
    });
  });

  it("the first that applies wins", () => {
    const said = (given: Given, over?: Over) => foot(given, over).said;
    const busy: Given = { state: "running", asks: true, cutout: "failed" };
    const approved: Given = { ...busy, take: "approved" };
    // The reference photo, the frame's own take and the product's photo come
    // before an approval; an approval comes before everything else.
    const late = { reference: false, inBatch: true, photo: false };
    expect(said(approved, late)).toBe(NO_REFERENCE);
    expect(said(approved, { ...late, reference: true })).toBe(OWN_TAKE);
    expect(said(approved, { photo: false })).toBe(NO_PHOTO);
    for (const state of ["approved", "delivered"] as const) {
      for (const { name, given } of ROWS) {
        const step = foot(
          { ...given, take: "approved" },
          { view: { state, failed: false } },
        );
        expect([step.said, step.action, step.approve], name).toEqual([
          "",
          null,
          false,
        ]);
      }
    }
    // A setting on its way, then a mount on its way, whatever the cut-out.
    for (const cutout of CUTOUTS) {
      for (const state of ["queued", "running", "retrying"] as const) {
        expect(said({ state, cutout, asks: true }), `${state}, ${cutout}`).toBe(
          said({ state, asks: true }),
        );
      }
      for (const [making, words] of [
        ["waiting", WAITS],
        ["running", LAYING],
      ] as const) {
        expect(said({ state: "found", making, cutout }), cutout).toBe(words);
      }
    }
    // The cut-out, before any setting: one that failed, one with no usable
    // marker, one ready to mount and one whose mount failed.
    for (const cutout of ["off", "queued", "running", "failed"] as const) {
      for (const given of [
        { state: "failed" },
        { state: "missing" },
        { state: "unchecked" },
        { state: "found" },
        { state: "found", refusal: "angle" },
        { state: "found", making: "failed" },
      ] as Given[]) {
        expect(said({ ...given, cutout }), JSON.stringify(given)).toBe(
          said({ cutout }),
        );
      }
    }
    // A setting that is mounted reads so, whatever is still written of the
    // mount Kiln was to make.
    for (const making of ["waiting", "running", "failed"] as const) {
      expect(
        said({ state: "found", mounted: true, take: "take", making }),
      ).toContain(MOUNTED);
    }
  });

  it("the promise to lay the photo is said only of a setting on its way that asks for it", () => {
    for (const { name, given } of ROWS) {
      const keeps =
        given.asks && (given.state === "queued" || given.state === "running");
      expect(foot(given).said.includes(PROMISE), name).toBe(keeps === true);
      expect(foot({ ...given, asks: false }).said, name).not.toContain(PROMISE);
    }
  });

  it("over a take to review, a paid step and a mount each say what replaces it, in their own words", () => {
    const over = (given: Given, who: Over = {}) =>
      foot({ ...given, take: "take" }, who);
    const paid = ROWS.filter((r) => r.offer === "pay").map((r) => r.given);
    for (const given of paid) {
      const name = JSON.stringify(given);
      expect(over(given).replaces, name).toBe(REPLACED);
      // Beside the state's sentence, never in it: a failure is said in red.
      expect(over(given).said, name).toBe(foot(given).said);
      expect(over(given).said, name).not.toContain("replaces");
      if (!given.mounted) {
        expect(foot(given).replaces, name).toBeUndefined();
      }
      // It goes with its button.
      for (const refused of [
        over(given, { fits: () => false }),
        over({ ...given, blocked: NO_KEY }),
        over({ ...given, price: null }),
      ]) {
        expect(refused.action, name).toBeNull();
        expect(refused.replaces, name).toBeUndefined();
      }
    }
    for (const name of [
      "the mount waits its turn",
      "the mount is being made",
      "no mount was asked for",
      "the mount failed",
    ]) {
      expect(over(givenOf(name)).replaces, name).toBe(REPLACES);
      expect(over(givenOf(name)).said, name).toBe(foot(givenOf(name)).said);
      expect(foot(givenOf(name)).replaces, name).toBeUndefined();
    }
    for (const name of [
      "never cut out, no setting",
      "being cut out",
      "the marker was not looked at",
    ]) {
      expect(over(givenOf(name)).replaces, name).toBeUndefined();
    }
  });

  it("a take still to review keeps its approval beside the step, but while another is made; a test take has none", () => {
    for (const { name, given, offer } of ROWS) {
      const taken = { ...given, take: "take" } as const;
      // As the board reads the frame: one being made is not to review.
      const step = foot(taken);
      expect(step.approve, name).toBe(!viewOf(taken).composing);
      expect(step.offers, name).toEqual(offer ? [offer] : []);
      if (viewOf(taken).composing) continue;
      const test = foot(taken, { view: { ...REVIEW, test: true } });
      expect(test.approve, name).toBe(false);
    }
  });
});

// Whether something paid can run now: the panel's own words for it, by who
// reads. A member is told whom to ask, and is sent to no setting.
const MONTH = { fits: () => false };
const PAY: {
  name: string;
  given: Given;
  over: Over;
  refusal: string | null;
  providers: boolean;
}[] = [
  {
    name: "it can run, the owner",
    given: {},
    over: {},
    refusal: null,
    providers: false,
  },
  {
    name: "it can run, a member",
    given: { owner: false },
    over: { ask: "Ana" },
    refusal: null,
    providers: false,
  },
  {
    name: "over the month's limit, the owner",
    given: {},
    over: MONTH,
    refusal:
      "It could cost up to $0.13, over what is left of this month's limit. A cheaper model may fit.",
    providers: false,
  },
  {
    name: "over the month's limit, a member",
    given: { owner: false },
    over: { ...MONTH, ask: "Ana" },
    refusal: "Over this month's limit: ask Ana.",
    providers: false,
  },
  {
    name: "the provider is blocked or has no key, the owner",
    given: { blocked: NO_KEY },
    over: {},
    refusal: NO_KEY,
    providers: true,
  },
  {
    name: "the provider is blocked or has no key, a member",
    given: { blocked: "Ask Ana for a key.", owner: false },
    over: { ask: "Ana" },
    refusal: "Ask Ana for a key.",
    providers: false,
  },
  {
    name: "the model has no price, the owner",
    given: { price: null },
    over: {},
    refusal:
      "This frame's model cannot make a setting now; pick another under Model.",
    providers: false,
  },
  {
    name: "the model has no price, a member",
    given: { price: null, owner: false },
    over: { ask: "Ana" },
    refusal:
      "This frame's model cannot make a setting now; pick another under Model.",
    providers: false,
  },
];

describe("who can pay for a composed frame's scene", () => {
  it.each(PAY)(
    "$name: every step with a price follows it, and no free one does",
    ({ given: who, over, refusal, providers }) => {
      for (const { name, given, said, offer } of ROWS) {
        const step = foot({ ...given, ...who }, over);
        const priced = offer === "pay";
        const refused = priced && refusal !== null;
        // The state's own sentence stays.
        expect(step.said, name).toBe(said);
        expect(step.offers, name).toEqual(offer && !refused ? [offer] : []);
        expect(step.price, name).toEqual(priced && !refused ? PRICE : null);
        expect(step.refusal, name).toBe(refused ? refusal : null);
        expect(step.providers, name).toBe(refused && providers);
      }
    },
  );
});

describe('a composed frame\'s "Empty scene" panel', () => {
  it.each(PAY)(
    "$name: it never disagrees with the foot on what can be paid for, mounted or looked at again",
    ({ given: who, over }) => {
      for (const { name, given } of ROWS) {
        const frame = composedFrame({ ...given, ...who }, over);
        // The cut-out's button is the foot's alone.
        const offers = footOffers(frame).filter((o) => o !== "cutout");
        expect(panelOffers(frame.setting), name).toEqual(offers);
        // A new scene of one landed is another one, in both.
        if (offers.includes("pay")) {
          expect(frame.setting.price, name).toEqual(frame.footer.price);
        }
      }
    },
  );

  it("its paid button has the foot's words", () => {
    for (const { name, given, offer, button } of ROWS) {
      if (offer !== "pay") continue;
      expect(composedFrame(given).setting.make, name).toBe(button);
    }
  });

  it("before the cut-out is done, and on a found marker, it says the foot's sentence, with no way out of its own", () => {
    const unready = ROWS.filter(
      ({ given }) => (given.cutout ?? "done") !== "done",
    );
    const found = ROWS.filter(({ given }) => given.state === "found");
    for (const { name, given, said } of [...unready, ...found]) {
      const { setting } = composedFrame(given);
      const { held, mount } = setting;
      const section = [...(held?.lines ?? []), ...(mount?.lines ?? [])];
      expect(section.join(" "), name).toBe(said);
      expect(mount?.cutoutHref ?? null, name).toBeNull();
    }
  });

  it("where the camera is now decides the sentence of an angle, at the foot and in the panel", () => {
    for (const [camera, words] of [
      [
        "down",
        `${ANGLE} Set the camera to eye level, then make another scene.`,
      ],
      ["level", `${ANGLE} Make another scene.`],
    ] as const) {
      const { footer, setting } = composedFrame({
        state: "found",
        refusal: "angle",
        camera,
      });
      expect(footer.lines).toEqual([words]);
      expect(setting.mount?.lines).toEqual([words]);
    }
  });

  it("on an approved frame a new setting waits for the maker: it says so, and sells another scene", () => {
    const approved = { state: "found", take: "approved" } as const;
    // Kiln leaves an approved take alone: a mount still waiting or running
    // will be skipped, so it is not mentioned.
    for (const making of [null, "waiting", "running", "failed"] as const) {
      for (const state of ["approved", "delivered"] as const) {
        const { setting } = composedFrame(
          { ...approved, asks: true, making },
          { view: { ...APPROVED, state } },
        );
        expect(setting.mount).toMatchObject({
          lines: [
            "A new setting is ready. Your approved photo stays until you mount the new one.",
          ],
          start: "Mount my product",
          replaces:
            "It replaces this frame's approved take; you approve the new one.",
        });
        expect(panelOffers(setting)).toEqual(["pay", "mount"]);
        // Beside that button: another one takes this setting's place, not the
        // approved take's. A generated frame's note is its own.
        expect(setting.make).toBe("Make another scene");
        expect(setting.lines.at(-1)).toBe(
          "Another scene replaces this setting.",
        );
        expect(settingOf(approved).lines.at(-1)).toBe(
          "The new setting replaces this one.",
        );
      }
    }
    // The approved take is this setting's own: nothing new is ready.
    expect(
      composedFrame({ ...approved, mounted: true }).setting.mount?.lines,
    ).toEqual([MOUNTED]);
    // One on its way is not promised to land on it.
    for (const state of ["queued", "running"] as const) {
      const { setting } = composedFrame({
        state,
        asks: true,
        take: "approved",
      });
      expect(JSON.stringify(setting)).not.toContain(PROMISE);
    }
  });

  it("a kept frame, with no step at its foot, has a way to the product's page wherever that is the next step", () => {
    const settings: Given[] = [
      { state: "none" },
      { state: "failed" },
      { state: "missing" },
      { state: "found" },
      { state: "found", refusal: "angle" },
    ];
    for (const state of ["approved", "delivered"] as const) {
      const view = { ...APPROVED, state };
      const panel = (given: Given) =>
        composedFrame({ ...given, take: "approved" }, { view }).setting;
      for (const setting of settings) {
        for (const [given, way] of [
          [{ cutout: "none" }, "cutout"],
          [{ cutout: "failed", reason: "timeout" }, "cutout"],
          [{ cutout: "failed", reason: "photo" }, "cutout"],
          [{ cutout: "queued" }, null],
          [{ cutout: "running" }, null],
          [{ cutout: "off" }, null],
          [{ cutout: "done" }, null],
        ] as [Given, "cutout" | null][]) {
          const name = JSON.stringify({ state, ...setting, ...given });
          const { held, mount } = panel({ ...setting, ...given });
          // Said once: by the mount section when there is one, which has its
          // own link, else under the held sentence.
          expect(held?.way ?? null, name).toBe(mount ? null : way);
          if (way) {
            expect(mount?.cutoutHref ?? held?.lines[0], name).toBeTruthy();
          }
        }
      }
      // A product with no photo: its page, from the top.
      const bare = composedFrame(
        { photo: false, take: "approved" },
        { view, photo: false },
      ).setting;
      expect(bare.held).toMatchObject({ lines: [NO_PHOTO], way: "product" });
    }
    // Where the foot has the step, the panel has no way of its own.
    for (const { name, given } of ROWS) {
      expect(composedFrame(given).setting.held?.way, name).toBeUndefined();
    }
  });
});
