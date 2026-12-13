import { describe, expect, it } from "vitest";
import { batchWords } from "@/server/batch-end";

describe("a setting batch's end", () => {
  it("a setting batch that landed, failed or was canceled says so in the setting's words", () => {
    const end = {
      projectId: "p",
      setting: true,
      count: 1,
      done: 0,
      failed: 0,
      canceled: 0,
    };
    expect(batchWords({ ...end, done: 1 })).toBe(
      "The setting for a frame landed: it waits on the board.",
    );
    expect(batchWords({ ...end, failed: 1 })).toBe(
      "The setting for a frame failed.",
    );
    expect(batchWords({ ...end, canceled: 1 })).toBe(
      "The setting for a frame was canceled.",
    );
    // A frames' batch keeps its own words.
    expect(batchWords({ ...end, setting: false, done: 1 })).toBe(
      "The frame of the last batch landed: it waits for review on the board.",
    );
  });
});
