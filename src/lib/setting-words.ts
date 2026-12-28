// What a frame's setting panel says in each state: a pure function of what
// the server hands the browser. An owner and a member read the same words;
// only a refusal or a failure, made for the reader before it arrives,
// differs. Nothing of the job, the request or the mask reaches the browser.

import type { JobStatus } from "@/domain/queue";
import type { SceneMarker } from "@/domain/scene-marker";
import type { CutoutView } from "@/lib/cutout-words";
import type { FrameCamera, MountView } from "@/lib/mount-words";

export type SettingState =
  | "none"
  | "queued"
  | "running"
  | "retrying"
  | "found"
  | "missing"
  | "ambiguous"
  | "cut-off"
  | "unchecked"
  | "failed"
  | "canceled";

export const SETTING_TITLE = "The setting alone";
export const SETTING_INTRO =
  "The place alone, at your product's real size: a blank magenta marker stands where the product goes. The setting is never delivered.";
const REPLACES = "The new setting replaces this one.";
export const SETTING_FOUND = "Kiln found where your product goes.";
// Before anything is spent, for a product made from a photo.
const CAMERA_ABOVE =
  "Seen from above, your front photo may not sit right in this setting; set the camera to eye level.";
const ONE_K =
  "This model makes the setting at 1K; your product will be sharper on a 2K model.";
export const PROVIDERS_HREF = "/settings#providers";

export const SETTING_BUTTON: Record<SettingState, string> = {
  none: "Setting only",
  canceled: "Setting only",
  queued: "Setting · queued",
  running: "Setting · making…",
  retrying: "Setting · trying again…",
  found: "Setting · marker found",
  missing: "Setting · no clear marker",
  ambiguous: "Setting · no clear marker",
  "cut-off": "Setting · no clear marker",
  unchecked: "Setting · not looked at",
  failed: "Setting · failed",
};

export const SETTING_FAILED = "The setting failed.";
export const SETTING_SAID: Partial<Record<SettingState, string>> = {
  queued: "In the queue. You can leave this page.",
  running: "Making the setting…",
  retrying: "The first try failed; Kiln is trying once more.",
  found: SETTING_FOUND,
  missing:
    "Kiln could not find the magenta marker in this setting, so it cannot tell where your product goes. Make another one; nothing more is spent until you do.",
  ambiguous:
    "Kiln found more than one magenta shape here and cannot tell which is your product's place. Make another one.",
  "cut-off":
    "The marker runs off the edge of this setting, so your product would not fit in the frame. Make another one.",
  unchecked:
    "Kiln could not look for the marker this time. Looking again is free.",
  canceled: "The setting was canceled before it started; nothing was spent.",
};
// Said after the queued and the running sentence of a setting that asks for
// its mount, at a composed frame's foot.
export const SETTING_THEN_MOUNT = "Kiln lays your photo on it when it lands.";

// The states of a finished setting, which show its image.
const LANDED: SettingState[] = [
  "found",
  "missing",
  "ambiguous",
  "cut-off",
  "unchecked",
];
const WAITING: SettingState[] = ["queued", "running", "retrying"];
// Whether a setting is on its way: nothing more can be asked of it yet.
export const settingOnItsWay = (state: SettingState): boolean =>
  WAITING.includes(state);

// The frame's setting from its latest job, with a frame's attempt rule
// (slotState), and the marker of a finished one.
export function settingState(
  job: { status: JobStatus; attempt: number } | null,
  marker: SceneMarker | null,
): SettingState {
  if (!job) return "none";
  switch (job.status) {
    case "queued":
      return job.attempt >= 1 ? "retrying" : "queued";
    case "running":
      return job.attempt >= 2 ? "retrying" : "running";
    case "failed":
      return "failed";
    case "canceled":
      return "canceled";
    case "done":
      // A finished setting whose record no longer reads was not looked at.
      return marker?.status ?? "unchecked";
  }
}

// What a paid button's click is held to: what its page showed.
export type SettingPage = Pick<FrameSettingView, "mounts" | "ended">;

export const SETTING_STALE =
  "This frame changed since you opened this page, so nothing was made or charged. See how it is now, then ask again.";

type Corners = {
  tl: [number, number];
  tr: [number, number];
  br: [number, number];
  bl: [number, number];
};

// The product photo's cut-out, as a frame reads it.
export interface FrameCutout {
  state: CutoutView["state"];
  reason: string | null;
  // Asking for it fetches Kiln's model first.
  fetchesModel: boolean;
}

// Everything the browser receives about a frame's setting.
export interface FrameSettingView {
  state: SettingState;
  button: string;
  lines: string[];
  sizeLine: string | null;
  // Where the found marker sits, in the setting's pixels: a measurement, not
  // a sentence.
  foundLine: string | null;
  image: { url: string; width: number; height: number } | null;
  outline: Corners | null;
  price: { typical: number; max: number } | null;
  // The make button's words; null when none is offered.
  make: string | null;
  // What a new setting is warned of before it is paid for, from the frame as
  // it is now: its camera looks down, or its model makes 1K. The lines may
  // already say it, of the setting that landed.
  ahead?: string[];
  // What the paid button is pressed on, sent back with it, so a page that has
  // gone stale buys nothing: Kiln mounts the setting when it lands
  // (composedPanel), and when the frame's latest one ended.
  mounts: boolean;
  ended: string | null;
  // On a composed frame, why no scene is sold now (composedPanel); null when
  // one is.
  held?: {
    lines: string[];
    failed: boolean;
    // A kept frame has no step at its foot, so the way to the product's page
    // is here: to its cut-out, or from the top.
    way?: "cutout" | "product";
  } | null;
  replaces: boolean;
  lookAgain: boolean;
  // Where the owner adds or replaces the blocked provider's key; null for a
  // member (whose line says whom to ask) and when nothing is blocked.
  providers: string | null;
  // The "Your product on it" section, added by the board's reader on a found
  // marker of a photo product; settingPanel leaves it out.
  mount?: MountView | null;
  // The frame's take, at the size it was composed at, while the section is
  // mounted: the panel shows it in place of the setting.
  mountedTake?: FrameSettingView["image"];
  // The frame's latest setting asks for its mount: Kiln lays the photo on it
  // when it lands. Added by the board's reader.
  asks?: boolean;
  // What a composed frame's next step is worked out from (composedStep),
  // added by the board's reader: codes and a size, never a row. The cut-out
  // of the product's photo, null while nothing on the board needs it read;
  // why the found marker cannot take the photo, and where the frame's camera
  // is now; the failure in the reader's words; the product's size.
  cutout?: FrameCutout | null;
  refusal?: "angle" | "shape" | "size" | null;
  camera?: FrameCamera;
  failure?: string | null;
  size?: string;
}

export function settingPanel(input: {
  state: SettingState;
  marker: SceneMarker | null;
  url: string | null;
  // The failure, already in the reader's words.
  failure: string | null;
  // Why the frame's provider cannot take the call now, in the reader's words.
  blocked: string | null;
  // The product's size, as dimensionsLabel writes it.
  size: string;
  // Where the setting stands (settingPlace); null leaves it out.
  place?: string | null;
  // Whether the reader is the studio's owner, who can add or replace a key.
  owner?: boolean;
  price: { typical: number; max: number } | null;
  ended: string | null;
  // A product made from a photo, which a mount lays on the setting: whether
  // the setting the panel tells of is seen from above, whether a new one
  // would be, and whether its model makes it at 1K.
  photo?: boolean;
  cameraAbove?: boolean;
  nextAbove?: boolean;
  oneK?: boolean;
}): FrameSettingView {
  const { state, marker, url, price } = input;
  const landed = LANDED.includes(state) && url !== null;
  const found = state === "found" ? (marker?.found ?? null) : null;
  const said: string[] = [];
  if (state === "failed") {
    // Two sentences: the reader's own failure sentence is not joined on.
    said.push(SETTING_FAILED);
    if (input.failure) said.push(input.failure);
  } else if (SETTING_SAID[state]) {
    said.push(SETTING_SAID[state]);
  }
  // A frame whose provider cannot take a paid call is offered no button.
  const blocked = settingOnItsWay(state) ? null : input.blocked;
  if (blocked) said.push(blocked);
  const make =
    settingOnItsWay(state) || blocked || !price
      ? null
      : landed
        ? "Make another setting"
        : "Make the setting";
  const replaces = landed && make !== null;
  const cautions = (above?: boolean) =>
    input.photo
      ? [...(above ? [CAMERA_ABOVE] : []), ...(input.oneK ? [ONE_K] : [])]
      : [];
  const seen =
    state === "none" || LANDED.includes(state)
      ? cautions(input.cameraAbove)
      : [];
  return {
    state,
    mounts: false,
    ended: input.ended,
    button: SETTING_BUTTON[state],
    lines: [SETTING_INTRO, ...said, ...seen, ...(replaces ? [REPLACES] : [])],
    sizeLine: [`marker ${input.size}`, "facing the camera", input.place]
      .filter(Boolean)
      .join(" · "),
    foundLine:
      found && marker
        ? `marker ${found.box.w} x ${found.box.h} px in a ${marker.scene.width} x ${marker.scene.height} setting`
        : null,
    image: landed
      ? {
          url,
          width: marker?.scene.width ?? 0,
          height: marker?.scene.height ?? 0,
        }
      : null,
    outline: found ? found.corners : null,
    price,
    make,
    ahead: settingOnItsWay(state) ? [] : cautions(input.nextAbove),
    replaces,
    lookAgain: state === "unchecked" && landed,
    providers: blocked && input.owner ? PROVIDERS_HREF : null,
  };
}
