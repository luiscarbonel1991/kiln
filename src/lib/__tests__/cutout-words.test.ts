import { describe, expect, expectTypeOf, it } from "vitest";
import { CUTOUT_REASONS } from "@/lib/cutout-reasons";
import {
  CUT_OUT_FIRST,
  type CutoutView,
  cutoutPanel,
  failureWords,
} from "@/lib/cutout-words";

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

// Each reason a row can keep, with what its sentence must say. The words
// themselves are the page's to choose; what a person needs from them is
// pinned: what happened and, where there is one, what to do.
const REASONS: [code: string, title: string, says: RegExp[]][] = [
  [
    "model-unreachable",
    "could not fetch the model",
    [/could not fetch/, /224 MB/, /pnpm cutout:model/, /network/],
  ],
  [
    "model-mismatch",
    "not the expected file",
    [/not the expected file/, /deleted/, /Try again/],
  ],
  [
    "photo",
    "cannot open this photo",
    [/cannot open this photo/, /PNG, JPEG or WebP/, /8000 px/],
  ],
  ["timeout", "took longer than two minutes", [/two minutes/, /Try again/]],
  ["runtime", "cannot run the model", [/cannot run/, /README/, /Cut-out/]],
  ["stopped", "stopped twice", [/stopped twice/, /Try again/]],
  [
    "memory",
    "stopped for lack of memory, most likely",
    [/most likely/, /memory/, /Try again/],
  ],
  [
    "crashed",
    "its process stopped before it answered",
    [/process/, /before it answered/, /Try again/],
  ],
  ["other", "something went wrong", [/something went wrong/, /Try again/]],
];
const OTHER = plain(failureWords("other"));
const RETRY = { label: "Try again", testId: "cutout-retry" };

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

  it("a cut-out stopped for lack of memory says most likely, never that memory was checked, and gives no figure", () => {
    const words = failureWords("memory");
    expect(words).toContain("most likely");
    expect(words).not.toMatch(/ran out of memory|was killed|SIGKILL|OOM/i);
    // How much a cut-out needs was measured on one machine: the README
    // carries the measurements, the panel no number.
    expect(words).not.toMatch(/\d+(\.\d+)?\s*(GB|GiB|MB)\b/i);
    // Neither sentence shows what only the server's log holds.
    for (const code of ["memory", "crashed"]) {
      expect(failureWords(code)).not.toMatch(
        /signal|exit code|stderr|pid|\bkB\b|\bMB\b/i,
      );
    }
  });

  it("whoever runs this Kiln is named one way, and asked: never told", () => {
    for (const [code] of REASONS) {
      const words = failureWords(code);
      expect(words, code).not.toMatch(/\btell\b/i);
      // Every mention of them reads "ask whoever runs this Kiln".
      for (const mention of words.matchAll(
        /(\S+) whoever\b( runs \S+ \S+)?/gi,
      )) {
        expect(mention[0].replace(/[.,;]$/, ""), code).toMatch(
          /^ask whoever runs this Kiln$/i,
        );
      }
    }
    // The ones that end on whom to turn to all end on the same words.
    for (const code of ["memory", "crashed", "other"]) {
      expect(failureWords(code), code).toMatch(/ask whoever runs this Kiln\.$/);
    }
  });

  it("a photo Kiln cannot open says where to act, and offers no retry of the same photo", () => {
    const words = failureWords("photo");
    // Replace the photo in the form, and save.
    expect(words).toMatch(/replace/i);
    expect(words).toMatch(/\bform\b/i);
    expect(words).toMatch(/\bsave\b/i);
    expect(words).not.toMatch(/try again/i);
    const panel = cutoutPanel(view({ state: "failed", reason: "photo" }));
    expect(panel.button?.testId).not.toBe("cutout-retry");
    expect(panel.button?.label).not.toBe("Try again");
    expect(panel).toMatchObject({ busy: false, picture: "photo" });
  });

  it("a studio that already has five cut-outs waiting has a sentence for it", async () => {
    // Whatever it is called: a sentence of this module's that names the
    // five and the wait.
    const module: Record<string, unknown> = await import("@/lib/cutout-words");
    const sentences = Object.values(module).flatMap((value) => {
      if (typeof value === "string") return [value];
      if (typeof value !== "function" || value.length > 1) return [];
      try {
        const said: unknown = (value as (count: number) => unknown)(5);
        return typeof said === "string" ? [said] : [];
      } catch {
        return [];
      }
    });
    const full = sentences.filter(
      (said) =>
        /\b(5|five)\b/i.test(said) && /wait|finish|done|before/i.test(said),
    );
    expect(full).toHaveLength(1);
    expect(full[0]).toMatch(/cut-outs?/i);
    expect(full[0]).toMatch(/[.!]$/);
    expect(full[0]).not.toMatch(/refused|error|limit exceeded|null|undefined/i);
  });

  it("what comes before a mount sends nobody to another page: the frame asks for it too", () => {
    expect(CUT_OUT_FIRST).toBe(
      "Cut out your product's photo first; it is free.",
    );
  });

  it("done by a model this Kiln has no name for: no model is named", () => {
    for (const segmenter of ["some-model@1a2b3c4", "birefnet@0000000", "x"]) {
      const panel = cutoutPanel(
        view({ state: "done", maskUrl: MASK, segmenter }),
      );
      expect(panel.sentence, segmenter).not.toMatch(/BiRefNet/i);
      expect(panel.sentence, segmenter).not.toMatch(/stand-in|mock/i);
      expect(panel.sentence, segmenter).not.toContain(segmenter);
      // Still a finished cut-out, said in a sentence.
      expect(panel.sentence.trim().split(/\s+/).length).toBeGreaterThan(3);
      expect(panel).toMatchObject({
        button: { label: "Show the photo", testId: "cutout-toggle" },
        picture: "cutout",
      });
    }
    // The pinned model keeps its name.
    expect(
      cutoutPanel(view({ state: "done", maskUrl: MASK, segmenter: LOCAL }))
        .sentence,
    ).toContain("BiRefNet lite");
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

  // The amount never breaks from its unit at the end of a line.
  const MODEL = "The first cut-out fetches Kiln's model once (224\u00a0MB).";

  it("never cut out, model not fetched yet: the 224 MB line", () => {
    expect(cutoutPanel(view({ modelReady: false }))).toEqual({
      sentence: INVITE,
      note: MODEL,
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

  for (const [code, title, says] of REASONS) {
    it(`failed: ${title}`, () => {
      const words = plain(failureWords(code));
      for (const said of says) expect(words, code).toMatch(said);
      const panel = cutoutPanel(view({ state: "failed", reason: code }));
      expect(plain(panel.sentence)).toBe(`${COULD_NOT}${words}`);
      expect(panel).toMatchObject({
        note: null,
        busy: false,
        picture: "photo",
      });
      // Trying again helps with everything but the photo itself.
      if (code !== "photo") expect(panel.button).toEqual(RETRY);
    });
  }

  it("a failed one tried again still fetches a model not here yet, and says so beside the button", () => {
    const failed = (reason: string, over: Partial<CutoutView> = {}) =>
      cutoutPanel(
        view({ state: "failed", reason, modelReady: false, ...over }),
      );
    for (const [code] of REASONS) {
      const { note, button } = failed(code);
      expect(note, code).toBe(button ? MODEL : null);
    }
    expect(failed("timeout", { segmenter: "fake" }).note).toBeNull();
  });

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
