import { type ProjectPlan, versionSource } from "./plan";
import { isStillsVideo } from "./video";

// A take made by a mock run (KILN_PROVIDERS=mock) is a stand-in, mostly a copy
// of the reference: the board and the editor say so, or it reads as a model
// that gave the photo back unchanged. The mark belongs to the take, not to the
// run showing it: a queued take's job says which mode made it (mockTakes), and
// one with no job (a studio card's, a video of stills) is known by the folder
// it is stored in.
export const MOCK_FOLDER = "mock-cards";
// A video Kiln put together from scenes a mock run made: still read as stills
// in motion (isStillsVideo).
export const MOCK_STILLS_FOLDER = `${MOCK_FOLDER}/stills`;

// On the print, and beside it.
export const MOCK_MARK = "Mock · not generated";
export const MOCK_LINE =
  "Made by a mock run: no model was called and nothing was paid.";

export function isMockCopy(url: string | undefined): boolean {
  if (!url || !URL.canParse(url)) return false;
  return new URL(url).pathname.includes(`/${MOCK_FOLDER}/`);
}

// What to say of a mock take, on the print, beside it and aloud: a video of
// stills was put together for real, out of scenes that were not.
export function mockWords(url: string): {
  mark: string;
  line: string;
  said: string;
} {
  return isMockCopy(url) && isStillsVideo(url)
    ? {
        mark: "Made with mock scenes",
        line: "Put together with scenes from a mock run, which no model made.",
        said: "made with mock scenes",
      }
    : { mark: MOCK_MARK, line: MOCK_LINE, said: "a mock, not generated" };
}

// A frame a delivery would carry whose take a mock run made.
export interface MockFrame {
  key: string;
  label: string;
  // Where it can be taken again: the frame itself, or the scene that a shared
  // one repeats.
  at: { destinationId: string; slotKey: string };
}

// The destination's frames switched on whose approved take is a mock: by the job that made
// it (`mocks`, mockTakes) or by the folder it is stored in.
export function mockFrames(
  plan: ProjectPlan,
  destinationId: string,
  mocks: string[],
): MockFrame[] {
  const slots =
    plan.destinations.find((d) => d.destinationId === destinationId)?.slots ??
    [];
  return slots.flatMap((slot) => {
    const take = slot.approvedOutput;
    if (slot.off || !take || slot.fill === "exact" || slot.fill === "photo") {
      return [];
    }
    if (!mocks.includes(take) && !isMockCopy(take)) return [];
    const source = slot.fill === "shared" ? versionSource(plan, slot) : null;
    const stills = isMockCopy(take) && isStillsVideo(take);
    return [
      {
        key: slot.key,
        label: stills ? `${slot.label} (mock scenes)` : slot.label,
        at: {
          destinationId: source?.destinationId ?? destinationId,
          slotKey: source?.slot.key ?? slot.key,
        },
      },
    ];
  });
}

// The ones the maker was not shown before sending: `seen` holds the keys of
// those they were.
export const unseenMocks = (
  frames: MockFrame[],
  seen: string[] | undefined,
): MockFrame[] => frames.filter((f) => !seen?.includes(f.key));

export const mockList = (frames: MockFrame[]): string =>
  `Mock takes, not generated: ${frames.map((f) => f.label).join(", ")}.`;
