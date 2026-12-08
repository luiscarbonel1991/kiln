import { describe, expect, expectTypeOf, it } from "vitest";
import { CUTOUT_REASONS } from "@/lib/cutout-reasons";
import { type CutoutView, cutoutPanel, failureWords } from "@/lib/cutout-words";

// What the cut-out panel says in each state, word for word. Owner and member
// are handed the same view, so there is one column of cases.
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

const START = { label: "Cut out the product", testId: "cutout-start" };
const INVITE =
  "Separate the product from its background, free, on this Kiln. Your photo stays as it is.";
const COULD_NOT = "Kiln could not cut out this photo: ";

// The spec writes the command as code; the page may or may not mark it.
const plain = (text: string) => text.replaceAll("`", "");

const REASONS: [code: string, title: string, words: string][] = [
  [
    "model-unreachable",
    "could not fetch the model",
    "it could not fetch its cut-out model (224 MB). Ask whoever runs this Kiln to run pnpm cutout:model where there is a network.",
  ],
  [
    "model-mismatch",
    "not the expected file",
    "the cut-out model it fetched was not the expected file, so it was deleted. Try again.",
  ],
  [
    "photo",
    "cannot open this photo",
    "it cannot open this photo. Use a PNG, JPEG or WebP of at most 8000 px on its longer side.",
  ],
  [
    "timeout",
    "took longer than two minutes",
    "it took longer than two minutes. Try again; if it happens again, the server may be short of memory.",
  ],
  [
    "runtime",
    "this machine cannot run it",
    "this machine cannot run Kiln's cut-out model. Ask whoever runs this Kiln to read the README's Cut-out section.",
  ],
  [
    "stopped",
    "stopped twice",
    "Kiln stopped twice while cutting it out. Try again; if it happens again, the server may be short of memory.",
  ],
  [
    "memory",
    "the machine stopped it",
    "the machine stopped it, most likely for lack of memory. A cut-out needs about 8 GB free while it runs. Try again; if it happens again, ask whoever runs this Kiln.",
  ],
  [
    "crashed",
    "its process stopped before it answered",
    "its cut-out process stopped before it answered. Try again; if it happens again, tell whoever runs this Kiln.",
  ],
  [
    "other",
    "something went wrong",
    "something went wrong on this Kiln. Try again; if it happens again, tell whoever runs it.",
  ],
];
const OTHER = REASONS.find(([code]) => code === "other")?.[2] ?? "";

describe("the cut-out panel's words", () => {
  it("every reason a row can keep has its sentence, the two of a dead cut-out process among them", () => {
    const codes: readonly string[] = CUTOUT_REASONS;
    expect(codes).toContain("memory");
    expect(codes).toContain("crashed");
    expect([...codes].sort()).toEqual(REASONS.map(([code]) => code).sort());
    // No two reasons read alike.
    expect(new Set(codes.map((code) => failureWords(code))).size).toBe(
      codes.length,
    );
  });

  it("a cut-out stopped by the machine says most likely, never that memory was checked", () => {
    const words = failureWords("memory");
    expect(words).toContain("most likely");
    expect(words).toContain("about 8 GB free");
    expect(words).not.toMatch(/ran out of memory|was killed|SIGKILL|OOM/i);
    // Neither sentence shows what only the server's log holds.
    for (const code of ["memory", "crashed"]) {
      expect(failureWords(code)).not.toMatch(
        /signal|exit code|stderr|pid|\bkB\b|\bMB\b/i,
      );
    }
  });

  it("never cut out, model ready", () => {
    expect(cutoutPanel(view())).toEqual({
      sentence: INVITE,
      note: null,
      button: START,
      busy: false,
      picture: "photo",
    });
  });

  it("never cut out, model not fetched yet: the 224 MB line", () => {
    expect(cutoutPanel(view({ modelReady: false }))).toEqual({
      sentence: INVITE,
      note: "The first one fetches Kiln's cut-out model once (224 MB).",
      button: START,
      busy: false,
      picture: "photo",
    });
  });

  it("never cut out on the stand-in: no line about the model", () => {
    expect(cutoutPanel(view({ segmenter: "fake", modelReady: false }))).toEqual(
      {
        sentence: INVITE,
        note: null,
        button: START,
        busy: false,
        picture: "photo",
      },
    );
  });

  it("queued and running: the same sentence, the button disabled", () => {
    const queued = cutoutPanel(view({ state: "queued" }));
    const running = cutoutPanel(view({ state: "running" }));
    expect(queued).toEqual({
      sentence: "Cutting out the product…",
      note: null,
      button: START,
      busy: true,
      picture: "photo",
    });
    expect(running).toEqual(queued);
    // Waiting says nothing of a model that may be on its way.
    expect(cutoutPanel(view({ state: "running", modelReady: false }))).toEqual(
      queued,
    );
  });

  it("done by the local model", () => {
    expect(cutoutPanel(view({ state: "done", maskUrl: MASK }))).toEqual({
      sentence:
        "Cut out by BiRefNet lite on this Kiln. The pixels are your photo's own.",
      note: null,
      button: { label: "Show the photo", testId: "cutout-toggle" },
      busy: false,
      picture: "cutout",
    });
  });

  it("done by the stand-in", () => {
    expect(
      cutoutPanel(view({ state: "done", maskUrl: MASK, segmenter: "fake" })),
    ).toEqual({
      sentence:
        "A stand-in mask (mock mode). The real cut-out runs with KILN_CUTOUT=local.",
      note: null,
      button: { label: "Show the photo", testId: "cutout-toggle" },
      busy: false,
      picture: "cutout",
    });
  });

  for (const [code, title, words] of REASONS) {
    it(`failed: ${title}`, () => {
      expect(plain(failureWords(code))).toBe(words);
      const panel = cutoutPanel(view({ state: "failed", reason: code }));
      expect(plain(panel.sentence)).toBe(`${COULD_NOT}${words}`);
      expect(panel).toMatchObject({
        note: null,
        button: { label: "Try again", testId: "cutout-retry" },
        busy: false,
        picture: "photo",
      });
    });
  }

  it("cut-outs off: no button", () => {
    for (const off of [
      view({ state: "off" }),
      view({ state: "off", segmenter: "fake", modelReady: false }),
    ]) {
      expect(cutoutPanel(off)).toEqual({
        sentence:
          "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.",
        note: null,
        button: null,
        busy: false,
        picture: "photo",
      });
    }
  });

  it("an unknown reason code reads as something went wrong, never as the code", () => {
    for (const code of ["ENOSPC: no space left", "", "weird-new-code"]) {
      expect(failureWords(code)).toBe(failureWords("other"));
      const { sentence } = cutoutPanel(view({ state: "failed", reason: code }));
      expect(plain(sentence)).toBe(`${COULD_NOT}${OTHER}`);
    }
    const none = cutoutPanel(view({ state: "failed", reason: null }));
    expect(plain(none.sentence)).toBe(`${COULD_NOT}${OTHER}`);
    // No sentence shows a code where a person reads: each is a sentence of
    // several words, never the code alone, and a code that is not itself an
    // everyday word ("model-mismatch") appears nowhere in it.
    for (const [code] of REASONS) {
      const words = failureWords(code);
      expect(words).not.toBe(code);
      expect(words.trim().split(/\s+/).length).toBeGreaterThan(3);
      expect(words).toMatch(/\.$/);
      if (code.includes("-")) expect(words).not.toContain(code);
    }
  });

  it("the view carries no path on disk and nothing about who is looking", () => {
    expectTypeOf<keyof CutoutView>().toEqualTypeOf<
      "photoUrl" | "state" | "maskUrl" | "segmenter" | "reason" | "modelReady"
    >();
    expectTypeOf<CutoutView["state"]>().toEqualTypeOf<
      "off" | "none" | "queued" | "running" | "done" | "failed"
    >();
    expectTypeOf<CutoutView["modelReady"]>().toEqualTypeOf<boolean>();
    // The words are made from the view alone: the same for anyone.
    for (const state of ["none", "queued", "done", "failed", "off"] as const) {
      const said = JSON.stringify(
        cutoutPanel(view({ state, maskUrl: MASK, reason: "timeout" })),
      );
      expect(said).not.toMatch(/\.kiln|\.onnx|owner|member/i);
    }
  });
});
