import { describe, expect, it } from "vitest";
import type { FrameCost } from "@/domain/project-cost";
import { frameCostLine } from "@/lib/frame-cost";

const frame = (over: Partial<FrameCost>): FrameCost => ({
  slotKey: "hero",
  label: "Hero",
  spentMicros: 0,
  takes: 0,
  settings: 0,
  approved: false,
  ...over,
});

describe("a frame's cost line", () => {
  it("a frame with takes and a setting reads $0.19 · 2 takes · 1 setting", () => {
    expect(
      frameCostLine(
        frame({ spentMicros: 190_000, takes: 2, settings: 1 }),
        "live",
      ),
    ).toBe("$0.19 · 2 takes · 1 setting");
    expect(
      frameCostLine(
        frame({ spentMicros: 260_000, takes: 1, settings: 2 }),
        "live",
      ),
    ).toBe("$0.26 · 1 take · 2 settings");
  });

  it("a frame with only a setting reads $0.07 · 1 setting", () => {
    expect(
      frameCostLine(frame({ spentMicros: 70_000, settings: 1 }), "live"),
    ).toBe("$0.07 · 1 setting");
  });

  it("a frame with takes and no setting reads as it did", () => {
    expect(
      frameCostLine(frame({ spentMicros: 120_000, takes: 2 }), "live"),
    ).toBe("$0.12 · 2 takes");
  });

  it("nothing shows in a mock run or before anything was spent", () => {
    expect(
      frameCostLine(
        frame({ spentMicros: 190_000, takes: 2, settings: 1 }),
        "mock",
      ),
    ).toBeUndefined();
    expect(frameCostLine(frame({}), "live")).toBeUndefined();
    expect(frameCostLine(undefined, "live")).toBeUndefined();
  });
});
