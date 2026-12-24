import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SuggestionView } from "@/server/chat/scene-suggestions";

vi.mock("@/app/actions/board", () => ({}));
vi.mock("@/app/actions/generation", () => ({}));

const { SuggestionCard } = await import("@/components/chat/suggestion-card");

const part = {
  input: {
    project: "p1",
    frame: "etsy.hero",
    why: "Its top does not show.",
    knobs: { camera: "overhead" },
  },
  output: {
    label: "Etsy · Hero",
    changes: [{ what: "Camera", from: "Eye level", to: "From above" }],
  },
};
const OPEN: SuggestionView = {
  state: "open",
  changes: part.output.changes,
  why: null,
  warning: null,
  notes: [],
  reads: true,
  taken: false,
  offer: null,
  first: false,
  making: null,
};
const html = (view?: Partial<SuggestionView>, disabled = false) =>
  renderToStaticMarkup(
    createElement(SuggestionCard, {
      part,
      view: view && { ...OPEN, ...view },
      disabled,
    }),
  );

describe("a suggestion's card", () => {
  it("shows the scene, why, and what moves, to apply for free", () => {
    for (const card of [html(), html({})]) {
      expect(card).toContain("Etsy · Hero");
      expect(card).toContain("Its top does not show.");
      expect(card).toContain("Eye level");
      expect(card).toContain("From above");
      expect(card).toContain("chat-tuning-apply");
      expect(card).not.toContain("$");
    }
  });

  it("in place, it offers the take at its price, and Apply is gone", () => {
    const card = html({
      state: "in-place",
      changes: [],
      offer: {
        next: { typical: 0.1, max: 0.2 },
        refusal: null,
        providers: false,
      },
    });
    expect(card).not.toContain("chat-tuning-apply");
    expect(card).toContain("In place.");
    expect(card).toContain("From above");
    expect(card).toContain("$0.10–0.20");
  });

  it("does not say the next take reads a change its own prompt keeps out", () => {
    const card = html({
      state: "in-place",
      notes: ["This scene runs its own prompt."],
      reads: false,
    });
    expect(card).toContain("/projects/p1/editor?card=etsy.hero");
    expect(card).toContain("This scene runs its own prompt.");
    expect(card).toContain("In place, but");
    expect(card).not.toContain("The next take reads it");
  });

  it("says when the scene's last take already has it", () => {
    const card = html({ state: "in-place", taken: true });
    expect(card).toContain("in the scene&#x27;s last take");
    expect(card).not.toContain("The next take reads it");
  });

  it("never offers what the server would refuse, and says why", () => {
    const blocked = html({
      state: "blocked",
      why: "Approved: undo the approval to tune it.",
    });
    expect(blocked).not.toContain("chat-tuning-apply");
    expect(blocked).toContain("undo the approval");
    const over = html({
      state: "in-place",
      offer: {
        next: null,
        refusal: "It could cost up to $0.20.",
        providers: false,
      },
    });
    expect(over).not.toContain("chat-tuning-providers");
    const keyless = html({
      state: "in-place",
      offer: { next: null, refusal: "No key.", providers: true },
    });
    expect(keyless).toContain("chat-tuning-providers");
    expect(over).not.toContain("chat-tuning-take");
    expect(over).toContain("It could cost up to $0.20.");
    expect(html({ state: "gone" })).not.toContain("chat-tuning-apply");
  });
});
