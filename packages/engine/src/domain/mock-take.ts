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
