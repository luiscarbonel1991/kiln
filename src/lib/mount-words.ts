// What a frame's "Your product on it" section says in each state: a pure
// function of what the server knows. An owner and a member read the same
// words. Nothing of a job, a mask, the photo's address or the mount's record
// reaches the browser: only the sentences, the controls offered and the
// current choices.

import {
  COVERING_FILL_BELOW,
  type MountChoices,
  type MountFront,
  type MountLight,
  type MountWarning,
} from "@/domain/mount";
import { CUTOUTS_OFF, failureWords } from "@/lib/cutout-words";
import type { SettingState } from "@/lib/setting-words";

export const MOUNT_TITLE = "Your product on it";
export const MOUNT_INTRO =
  "Kiln lays your own photo over the marker at its real size, matches the light and adds a contact shadow. Free.";
export const MOUNT_START = "Mount my product";
export const MOUNTING = "Mounting your product…";
export const MOUNTED = "Your product is mounted: it is this frame's take now.";
const REPLACES = "It replaces this frame's take.";
const REPLACES_APPROVED =
  "It replaces this frame's approved take; you approve the new one.";

export const MOUNT_FAILED =
  "Kiln could not mount your product this time; nothing was spent. Try again.";
export const MOUNT_IN_QUEUE =
  "This frame has a take in the queue; mount your product when it lands.";
export const MOUNT_STUDIO_BUSY =
  "Kiln is already mounting a product; try again in a moment.";
export const MOUNT_SERVER_BUSY =
  "Kiln is busy mounting other products; try again in a moment.";
export const MOUNT_ANGLE =
  "Kiln sees this marker from an angle, and your photo was taken from the front, so it would not sit right. Make another setting at eye level.";
export const MOUNT_SIZE_CHANGED =
  "Your product's size changed since this setting was made; make another setting.";
export const mountShapeWords = (size: string) =>
  `The marker came out a different shape from your product (${size}), so your product would not fit it. Make another setting.`;

const ATTEMPT_WORDS = {
  "studio-busy": MOUNT_STUDIO_BUSY,
  "server-busy": MOUNT_SERVER_BUSY,
  failed: MOUNT_FAILED,
} as const;

function warningWords(warning: MountWarning, size: string): string {
  switch (warning) {
    case "cutout-shape":
      return `Your cut-out is not the shape of your product (${size}); check it on the product's page.`;
    case "soft-photo":
      return "Your photo has fewer pixels than its place here, so the product may look soft.";
    case "small-at-1k":
      return "This setting is 1K and your product fills less than a quarter of it; a 2K setting keeps it sharper.";
    case "magenta-shows":
      return "Magenta shows around your product here. Move it back over the marker, or make another setting.";
  }
}

export interface MountView {
  state:
    | "off"
    | "no-cutout"
    | "cutting"
    | "cutout-failed"
    | "refused"
    | "busy"
    | "ready"
    | "mounted";
  lines: string[];
  // The start button's words, or null when none is offered.
  start: string | null;
  replaces: string | null;
  // The product's page, for the "Open the product" link.
  cutoutHref: string | null;
  // The arrows and Smaller / Larger.
  steps: boolean;
  // The current choice, or null when it is not offered.
  front: MountFront | null;
  light: MountLight | null;
  // In hundredths, whole numbers: a step never drifts off the 0.01 grid.
  nudge: { dx: number; dy: number; size: number };
  warnings: string[];
}

export function mountSection(input: {
  // A product made from a photo.
  photo: boolean;
  setting: SettingState;
  // The product's size, as dimensionsLabel writes it.
  size: string;
  productHref: string;
  cutout: {
    state: "off" | "none" | "queued" | "running" | "done" | "failed";
    reason: string | null;
  };
  // Why the setting's marker cannot take this photo.
  refusal: "angle" | "shape" | "size" | null;
  // A job queued or running on the frame.
  frameBusy: boolean;
  take: "none" | "take" | "approved";
  // The frame's take is the last mount.
  mounted: boolean;
  last: { choices: MountChoices; warnings: MountWarning[] } | null;
  // The marker's fill, from its record.
  fill: number | null;
  // What the reader's last click led to, when there is something to say.
  attempt: "mounting" | "studio-busy" | "server-busy" | "failed" | null;
}): MountView | null {
  if (!input.photo || input.setting !== "found") return null;
  const n = input.last?.choices.nudge;
  const view: MountView = {
    state: "ready",
    lines: [],
    start: null,
    replaces: null,
    cutoutHref: null,
    steps: false,
    front: null,
    light: null,
    nudge: n
      ? {
          dx: Math.round(n.dx * 100),
          dy: Math.round(n.dy * 100),
          size: Math.round(n.size * 100),
        }
      : { dx: 0, dy: 0, size: 0 },
    warnings: [],
  };
  const { cutout } = input;
  if (cutout.state === "off") {
    return { ...view, state: "off", lines: [CUTOUTS_OFF] };
  }
  const link = { cutoutHref: input.productHref };
  if (cutout.state === "none") {
    return {
      ...view,
      ...link,
      state: "no-cutout",
      lines: [
        "Kiln mounts your product's own photo here once it is cut out. Cut it out on its page; it is free.",
      ],
    };
  }
  if (cutout.state === "queued" || cutout.state === "running") {
    return {
      ...view,
      ...link,
      state: "cutting",
      lines: [
        "Your product's photo is being cut out. Come back to mount it when it is done.",
      ],
    };
  }
  if (cutout.state === "failed") {
    return {
      ...view,
      ...link,
      state: "cutout-failed",
      lines: [
        `Kiln could not cut out your product's photo: ${failureWords(cutout.reason)} Try again on its page.`,
      ],
    };
  }
  if (input.refusal) {
    return {
      ...view,
      state: "refused",
      lines: [
        input.refusal === "angle"
          ? MOUNT_ANGLE
          : input.refusal === "shape"
            ? mountShapeWords(input.size)
            : MOUNT_SIZE_CHANGED,
      ],
    };
  }
  if (input.frameBusy) {
    return { ...view, state: "busy", lines: [MOUNT_IN_QUEUE] };
  }
  if (input.attempt === "mounting") return { ...view, lines: [MOUNTING] };
  const said = input.attempt ? [ATTEMPT_WORDS[input.attempt]] : null;
  if (input.mounted && input.last) {
    const { choices, warnings } = input.last;
    return {
      ...view,
      state: "mounted",
      lines: said ?? [MOUNTED],
      steps: true,
      front:
        input.fill !== null && input.fill < COVERING_FILL_BELOW
          ? choices.front
          : null,
      light: choices.light,
      warnings: warnings.map((w) => warningWords(w, input.size)),
    };
  }
  return {
    ...view,
    lines: said ?? [MOUNT_INTRO],
    start: MOUNT_START,
    replaces:
      input.take === "approved"
        ? REPLACES_APPROVED
        : input.take === "take"
          ? REPLACES
          : null,
  };
}
