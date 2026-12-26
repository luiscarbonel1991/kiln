import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BatchEstimate,
  GenerationPanel,
} from "@/components/projects/generation-panel";

// The batch's dialog as drawn, with its state kept between renders as in
// slot-composed.test.ts: what a click sets is seen by the next render. An
// open dialog is a portal, left out of the markup: here it is drawn in place.
const page = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  asked: [] as Promise<unknown>[],
  clicks: {} as Record<string, (() => void) | undefined>,
  answer: {} as unknown,
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const useState = <T>(first: T) => {
    const slot = page.at++;
    if (!(slot in page.slots)) page.slots[slot] = first;
    const set = (next: T) => {
      page.slots[slot] = next;
    };
    return [page.slots[slot] as T, set];
  };
  const useTransition = () => [
    false,
    (work: () => unknown) => {
      page.asked.push(Promise.resolve(work()));
    },
  ];
  return { ...react, useState, useTransition, useEffect: () => {} };
});
vi.mock("@/app/actions/generation", () => ({
  enqueueGenerationAction: async () => page.answer,
  cancelBatchAction: async () => {},
}));
vi.mock("@/components/projects/product-changed", () => ({
  UpdateProjectButton: () => null,
}));
vi.mock("@/components/ui/confirm-dialog", () => ({
  ConfirmDialog: (props: {
    title: ReactNode;
    testId: string;
    children: ReactNode;
  }) =>
    createElement(
      "div",
      { role: "dialog", "data-testid": props.testId },
      createElement("h2", null, props.title),
      props.children,
    ),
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

const ESTIMATE: BatchEstimate = {
  count: 1,
  typicalMicros: 60_000,
  maxMicros: 90_000,
  models: [],
  cards: [],
  fallbacks: [],
  warnings: [],
};

function draw(estimate: BatchEstimate | null): string {
  page.at = 0;
  page.clicks = {};
  return renderToStaticMarkup(
    createElement(GenerationPanel, {
      projectId: "project-1",
      cardIds: ["etsy.hero"],
      estimate,
      batch: null,
      limit: {
        whose: "studio",
        spentMicros: 0,
        reservedMicros: 0,
        capMicros: 10_000_000,
      },
      mode: "live",
    }),
  );
}
const dialogOf = (markup: string) => {
  const at = markup.indexOf('role="dialog"');
  return at < 0 ? null : markup.slice(at);
};
const alertOf = (markup: string) =>
  dialogOf(markup)?.match(/<p role="alert"[^>]*>([^<]*)<\/p>/)?.[1];

beforeEach(() => {
  page.slots = [];
  page.asked = [];
});

describe("a batch the plan refused", () => {
  it("with nothing left to generate, the dialog stays, says so and keeps the reason", async () => {
    const refusal = "Hero is set to Composed: make it on the board.";
    page.answer = { error: refusal, planChanged: true };
    draw(ESTIMATE);
    page.clicks["generate-open"]?.();
    expect(alertOf(draw(ESTIMATE))).toBe("");
    page.clicks["generate-confirm-go"]?.();
    await Promise.all(page.asked);
    expect(alertOf(draw(ESTIMATE))).toBe(refusal);

    // The board caught up: the one scene it had is composed now.
    const left = draw(null);
    expect(dialogOf(left)).toContain("<h2>Nothing to generate now</h2>");
    expect(alertOf(left)).toBe(refusal);
    expect(left).not.toContain("generate-open");
    expect(left).not.toContain("generate-confirm-go");

    page.clicks["generate-confirm-close"]?.();
    expect(dialogOf(draw(null))).toBeNull();
  });

  it("with nothing to generate and nothing refused, there is no dialog", () => {
    expect(draw(null)).toBe("");
  });
});
