import { describe, expect, it } from "vitest";
import type { SlotView } from "@/domain/plan";
import {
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
  REPLACED,
  REPLACES,
  ROWS,
  WAITS,
} from "@/lib/__tests__/fixtures/composed-frame";
import type { composedPanel } from "@/lib/composed-step";

// A Composed frame's next step, from what the board knows of it: one sentence
// and at most one button for each state, whoever reads it, and what may be
// paid.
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

  it("over a take to review, what will replace it says so", () => {
    const over = (given: Given) => foot({ ...given, take: "take" }).said;
    const replacing = [
      ...ROWS.filter((r) => r.offer === "pay" && !r.given.mounted).map(
        (r) => r.given,
      ),
      givenOf("the mount waits its turn"),
      givenOf("the mount is being made"),
      givenOf("no mount was asked for"),
      givenOf("the mount failed"),
    ];
    for (const given of replacing) {
      expect(over(given).split(REPLACES), JSON.stringify(given)).toHaveLength(
        2,
      );
      expect(foot(given).said).not.toContain(REPLACES);
    }
    for (const given of [
      givenOf("never cut out, no setting"),
      givenOf("being cut out"),
      givenOf("the marker was not looked at"),
    ]) {
      expect(over(given)).not.toContain(REPLACES);
    }
    // A mounted take is replaced by the next scene, never by itself.
    expect(over(givenOf("mounted, to review"))).toBe(`${MOUNTED} ${REPLACED}`);
  });

  it("a take still to review keeps its approval beside the step; a test take has none", () => {
    for (const { name, given, offer } of ROWS) {
      const taken = { ...given, take: "take" } as const;
      const step = foot(taken, { view: REVIEW });
      expect(step.approve, name).toBe(true);
      expect(step.offers, name).toEqual(offer ? [offer] : []);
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
