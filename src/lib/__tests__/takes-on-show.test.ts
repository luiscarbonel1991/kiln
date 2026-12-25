import { describe, expect, it } from "vitest";
import { takesOnShow } from "@/lib/takes-on-show";

describe("the takes a board shows", () => {
  it("are each card's latest, and a scene repeated on another destination", () => {
    const board = {
      cards: [{ outputs: ["new.png", "old.png"] }, { outputs: [] }],
      plan: {
        destinations: [
          { slots: [{ fill: "scene" }] },
          { slots: [{ fill: "shared", approvedOutput: "shared.png" }] },
        ],
      },
    } as unknown as Parameters<typeof takesOnShow>[0];
    expect(takesOnShow(board)).toEqual(["new.png", "shared.png"]);
    expect(takesOnShow({ cards: [], plan: null })).toEqual([]);
  });
});
