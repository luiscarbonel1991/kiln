import { describe, expect, it } from "vitest";
import {
  isMockCopy,
  MOCK_FOLDER,
  MOCK_LINE,
  MOCK_MARK,
  MOCK_STILLS_FOLDER,
  mockFrames,
  mockList,
  mockWords,
  unseenMocks,
} from "@/domain/mock-take";
import { PlanSlot, type ProjectPlan } from "@/domain/plan";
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

describe("the frames of a delivery that are mocks", () => {
  const url = (name: string) => `https://stub.local/cards/${name}.png`;
  const slots = [
    { key: "hero", label: "Hero", approvedOutput: url("mock") },
    { key: "use", label: "In use", approvedOutput: url("real") },
    { key: "gift", label: "Gift", approvedOutput: url("mock"), off: true },
    {
      key: "again",
      label: "Again",
      fill: "shared",
      versionOf: "instagram.hero",
      approvedOutput: url("mock"),
    },
    { key: "scale", label: "Scale", fill: "exact", exact: "scale" },
    { key: "own", label: "Yours", fill: "photo", photo: url("mock") },
    {
      key: "video",
      label: "Listing video",
      fill: "video",
      approvedOutput: "https://stub.local/mock-cards/stills/a.mp4",
    },
  ].map((s) => PlanSlot.parse({ purpose: "p", aspect: "1:1", ...s }));
  const plan = {
    destinations: [
      { destinationId: "etsy", slots },
      {
        destinationId: "instagram",
        slots: [
          PlanSlot.parse({
            key: "hero",
            label: "Hero",
            purpose: "p",
            aspect: "1:1",
            approvedOutput: url("mock"),
          }),
        ],
      },
    ],
  } as unknown as ProjectPlan;
  const found = mockFrames(plan, "etsy", [url("mock")]);

  const at = (destinationId: string, slotKey: string) => ({
    destinationId,
    slotKey,
  });

  it("are the approved ones switched on, by the job or by the folder", () => {
    expect(found).toEqual([
      { key: "hero", label: "Hero", at: at("etsy", "hero") },
      // A shared frame is taken again where the scene it repeats is.
      { key: "again", label: "Again", at: at("instagram", "hero") },
      {
        key: "video",
        label: "Listing video (mock scenes)",
        at: at("etsy", "video"),
      },
    ]);
  });

  it("are unseen until the maker was shown each one", () => {
    expect(unseenMocks(found, undefined)).toEqual(found);
    expect(unseenMocks(found, ["hero", "again"]).map((f) => f.key)).toEqual([
      "video",
    ]);
    expect(unseenMocks(found, ["hero", "again", "video"])).toEqual([]);
  });

  it("are named in one sentence", () => {
    expect(mockList(found.slice(0, 2))).toBe(
      "Mock takes, not generated: Hero, Again.",
    );
  });
});
