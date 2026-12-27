import { describe, expect, it } from "vitest";
import type { MountFacts } from "@/server/mount-skip";

// Whether Kiln still lays the photo on a setting that asked for it, from what
// the board says of the frame now: a code, or null to go on. Pure: the same
// question is asked before anything is fetched and again right before the
// take is written.
type Skip = ReturnType<
  typeof import("@/server/mount-skip")["mountSkip"]
> | null;

const skip = async (over: Partial<MountFacts> = {}): Promise<Skip> => {
  const { mountSkip } = await import("@/server/mount-skip");
  return mountSkip({ ...READY, ...over });
};

// A composed frame, its photo cut out, whose latest setting is the one that
// asked and takes the photo; nothing mounted, approved or in the queue.
const READY: MountFacts = {
  off: false,
  realism: "composed",
  settingJobId: "setting-1",
  latestSettingId: "setting-1",
  mounted: false,
  approved: false,
  cutoutDone: true,
  refusal: null,
  busy: false,
};

// Each thing that can change while it waits, in the order it is asked: the
// first that holds is the code.
const CHANGES: [code: NonNullable<Skip>, over: Partial<MountFacts>][] = [
  // A frame that is off has no realism at all.
  ["off", { off: true, realism: null }],
  ["dial", { realism: "generated" }],
  ["newer", { latestSettingId: "setting-2" }],
  ["mounted", { mounted: true }],
  ["approved", { approved: true }],
  ["cutout", { cutoutDone: false }],
  ["refused", { refusal: "size" }],
  ["busy", { busy: true }],
];

describe("why Kiln does not mount a setting that waited", () => {
  it("with nothing changed it goes on", async () => {
    expect(await skip()).toBeNull();
  });

  it.each(CHANGES)("%s", async (code, over) => {
    expect(await skip(over)).toBe(code);
  });

  it("every reason a marker cannot take the photo is one code", async () => {
    for (const refusal of ["size", "angle", "shape"] as const) {
      expect(await skip({ refusal }), refusal).toBe("refused");
    }
  });

  // The two answers of the dial cannot hold at once: a frame that is off has
  // no realism.
  const pairs = CHANGES.flatMap(([first, a], i) =>
    CHANGES.slice(i + 1)
      .filter(([second]) => !(first === "off" && second === "dial"))
      .map(([second, b]) => [first, second, { ...b, ...a }] as const),
  );

  it.each(pairs)("%s comes before %s", async (first, _second, both) => {
    expect(await skip(both)).toBe(first);
  });
});
