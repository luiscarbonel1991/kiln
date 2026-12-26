import { describe, expect, it } from "vitest";
import type { MasterAsset } from "@/domain/master-asset";
import { planProject, type SlotView, slotState } from "@/domain/plan";
import { Product } from "@/domain/product";
import { slotCards } from "@/lib/project-start";
import { CATALOG } from "@/lib/recipes";
import { payOffer, sceneOffer } from "@/lib/scene-offer";

// What a scene's panel may offer: a price only for what the queue would take.
const product = Product.parse({
  id: "prod-o",
  sku: "OF-01",
  name: "Hallway piece",
  family: "Home",
  dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
  shape: "rounded rectangle",
  material: "birch plywood",
  treatment: "engraved",
  colours: [{ key: "birch", name: "Birch", face: "#E3C9A0" }],
  defaultColour: "birch",
  typography: { family: "Fraunces" },
  source: { kind: "photo", assetUrl: "https://storage.test/piece.png" },
});
const master: MasterAsset = {
  id: "m-1",
  origin: "product",
  sourcePrompt: null,
  assetUrl: "https://storage.test/piece.png",
  mime: "image/png",
};
const plan = planProject({
  product,
  type: "launch",
  destinationIds: ["etsy", "instagram"],
  catalog: CATALOG,
});
const cards = slotCards(plan, master, product);
const scenes = plan.destinations.flatMap((d) =>
  d.slots
    .filter((s) => s.fill === "scene")
    .map((slot) => {
      const id = `${d.destinationId}.${slot.key}`;
      const card = cards.find((c) => c.id === id);
      if (!card) throw new Error(id);
      return { id, slot, card };
    }),
);
const QUOTE = { typicalMicros: 60_000, maxMicros: 90_000 };

function offer(
  over: Partial<Parameters<typeof sceneOffer>[0]> = {},
  scene = scenes[0],
) {
  const taken = {
    ...scene.card,
    status: "done" as const,
    outputs: ["https://storage.test/1.png"],
  };
  return sceneOffer({
    slot: scene.slot,
    card: taken,
    view: slotState(scene.slot, taken),
    quote: QUOTE,
    blocked: null,
    waits: false,
    fits: () => true,
    ask: null,
    ...over,
  });
}

describe("what a scene can be asked for", () => {
  it("every scene to review can be taken again, with knobs or without", () => {
    expect(scenes.some((s) => !s.slot.knobs)).toBe(true);
    for (const scene of scenes) {
      expect(offer({}, scene)?.next, scene.id).toEqual({
        typical: 0.06,
        max: 0.09,
      });
    }
  });

  it("nothing while it is in a batch, approved, off, or its source is not approved", () => {
    const states: SlotView[] = [
      { state: "queued", failed: false, inBatch: true },
      { state: "generating", failed: false },
      { state: "approved", failed: false },
    ];
    for (const view of states) expect(offer({ view })).toBeNull();
    expect(offer({ slot: { ...scenes[0].slot, off: true } })).toBeNull();
    expect(offer({ waits: true })).toBeNull();
  });

  it("over the month's limit it says so; a member reads no amount", () => {
    const over = { fits: () => false };
    const owner = offer(over);
    expect(owner).toMatchObject({ next: null, test: null, providers: false });
    expect(owner?.refusal).toContain("$0.09");
    const member = offer({ ...over, ask: "Ana" });
    expect(member?.next).toBeNull();
    expect(member?.refusal).toBe("Over this month's limit: ask Ana.");
    expect(member?.refusal).not.toContain("$");
  });

  it("a test take stays when only the full one is over the limit", () => {
    const [scene] = scenes;
    const model = {
      ...scene.card.model,
      provider: "openai" as const,
      model: "gpt-image-2",
    };
    const o = offer({
      card: { ...scene.card, model },
      fits: (micros) => micros < QUOTE.maxMicros,
    });
    expect(o?.next).toBeNull();
    expect(o?.test?.max).toBeGreaterThan(0);
  });

  it("a blocked provider gives its reason, and the owner the way to Settings", () => {
    const blocked = "Google has no key.";
    expect(offer({ blocked })).toEqual({
      next: null,
      test: null,
      refusal: blocked,
      providers: true,
    });
    expect(offer({ blocked, ask: "Ana" })?.providers).toBe(false);
  });

  it("its own refusal from the queue is what it says", () => {
    expect(offer({ quote: { refusal: "Pick another model." } })).toMatchObject({
      next: null,
      refusal: "Pick another model.",
    });
  });

  it("a composed frame is offered no take, and says why even with no key", () => {
    const words =
      '"Marketplace hero" is set to Composed: make its setting on the board, or set it to Generated.';
    const hero = scenes.find((s) => s.id === "etsy.hero");
    if (!hero) throw new Error("no hero");
    const said = { next: null, test: null, refusal: words, providers: false };
    const composed = { realism: "composed" as const };
    const drawn = { realism: "generated" as const };
    for (const over of [
      {},
      { blocked: "Google has no key." },
      { blocked: "Google has no key.", ask: "Ana" },
      { quote: { refusal: "Pick another model." } },
      { quote: undefined },
      { fits: () => false },
      { fits: () => false, ask: "Ana" },
    ]) {
      expect(offer({ ...composed, ...over }, hero)).toEqual(said);
    }
    // Nothing is said of a frame that could not be asked for anyway.
    expect(
      offer(
        {
          ...composed,
          view: { state: "queued", failed: false, inBatch: true },
        },
        hero,
      ),
    ).toBeNull();
    // A generated one is offered its take as before.
    expect(offer({ ...drawn, ask: null }, hero)?.next).toEqual({
      typical: 0.06,
      max: 0.09,
    });
  });
});

const PAID = { typicalMicros: 117_000, maxMicros: 127_000 };
const PRICE = { typical: 0.117, max: 0.127 };
type Pay = Parameters<typeof payOffer>[0];
const asked = (over: Partial<Pay> = {}): Pay => ({
  quote: PAID,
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
    expect(payOffer(asked(over))).toEqual(answer);
  });

  it("the month is asked about the most it may cost", () => {
    const micros: number[] = [];
    payOffer(
      asked({
        fits: (most: number) => {
          micros.push(most);
          return true;
        },
      }),
    );
    expect(micros).toEqual([PAID.maxMicros]);
  });

  it("a member reads no amount and no link", () => {
    for (const over of [
      { blocked: MEMBER_LINE },
      { blocked: MEMBER_REJECTED },
      { fits: () => false },
      { quote: { refusal: RETIRED } },
    ]) {
      const answer = payOffer(asked({ ...over, ask: "Ana" }));
      expect(answer).toMatchObject({
        refusal: expect.any(String),
        providers: false,
      });
      expect(JSON.stringify(answer)).not.toMatch(/\$|Settings/);
    }
  });
});
