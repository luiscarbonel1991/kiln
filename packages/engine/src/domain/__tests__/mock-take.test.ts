import { describe, expect, it } from "vitest";
import {
  isMockCopy,
  MOCK_FOLDER,
  MOCK_LINE,
  MOCK_MARK,
  MOCK_STILLS_FOLDER,
  mockWords,
} from "@/domain/mock-take";
import { isStillsVideo } from "@/domain/video";

describe("a mock run's copy, by its address", () => {
  it("is known by the folder it is stored in", () => {
    expect(isMockCopy(`https://storage.test/kiln/${MOCK_FOLDER}/a.png`)).toBe(
      true,
    );
  });

  it("is never read into a real take, or into nothing", () => {
    expect(isMockCopy("https://storage.test/kiln/cards/a.png")).toBe(false);
    expect(
      isMockCopy(`https://storage.test/kiln/cards/a.png?from=/${MOCK_FOLDER}/`),
    ).toBe(false);
    expect(isMockCopy("blob:https://kiln.test/1")).toBe(false);
    expect(isMockCopy("not an address")).toBe(false);
    expect(isMockCopy(undefined)).toBe(false);
  });

  it("a video of mock scenes is still a stills video, in words of its own", () => {
    const video = `https://storage.test/kiln/${MOCK_STILLS_FOLDER}/a.mp4`;
    expect(isMockCopy(video)).toBe(true);
    expect(isStillsVideo(video)).toBe(true);
    // Kiln did put it together: "not generated" would be wrong.
    expect(mockWords(video)).toMatchObject({
      mark: "Made with mock scenes",
      said: "made with mock scenes",
    });
    expect(mockWords("https://storage.test/kiln/cards/a.png")).toEqual({
      mark: MOCK_MARK,
      line: MOCK_LINE,
      said: "a mock, not generated",
    });
  });
});
