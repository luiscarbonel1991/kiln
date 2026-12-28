import type { MountWarning } from "@/domain/mount";
import type { SlotView } from "@/domain/plan";
import type { SceneMarker } from "@/domain/scene-marker";
import { composedPanel } from "@/lib/composed-step";
import {
  type FrameCamera,
  mountSection,
  type SettingButton,
} from "@/lib/mount-words";
import {
  type FrameSettingView,
  type SettingState,
  settingPanel,
} from "@/lib/setting-words";

// One frame set to Composed, from what the board's reader hands over of it,
// and the table of what it says and offers for its cut-out and its setting.
// The foot, the "Empty scene" panel and the board are all checked against
// this one table.

export const PRICE = { typical: 0.117, max: 0.127 };
export const SIZE = "5 x 3 x 0.25 in";
export const SETTING_IMAGE = "https://storage.test/settings/hero.png";
export const NO_KEY = "OpenAI has no key.";

export const CUTOUTS = [
  "off",
  "none",
  "queued",
  "running",
  "done",
  "failed",
] as const;
export type Making = "waiting" | "running" | "failed" | null;

const marker = {
  v: 1,
  finder: "colour-1",
  status: "found",
  asked: {
    colour: "#ff00ff",
    colourName: "magenta",
    size: { w: 5, h: 3, d: 0.25, unit: "in" },
    shape: "rounded rectangle",
    view: "front",
    camera: "eye",
    distance: "medium",
    place: "beside a front door",
  },
  scene: { width: 2048, height: 2048 },
  found: {
    box: { x: 600, y: 700, w: 412, h: 248 },
    corners: {
      tl: [600, 700],
      tr: [1011, 700],
      br: [1011, 947],
      bl: [600, 947],
    },
    areaPx: 102_176,
    fill: 1,
    maskUrl: "https://storage.test/masks/hero.png",
    pxPerUnit: 82.4,
    aspect: { asked: 5 / 3, seen: 412 / 248 },
  },
  others: 0,
  checkedAt: "2026-12-12T10:00:00.000Z",
} as unknown as SceneMarker;

export interface Given {
  state?: SettingState;
  // The setting asks for its mount when it lands.
  asks?: boolean;
  // The mount Kiln makes of it.
  making?: Making;
  cutout?: (typeof CUTOUTS)[number];
  // Why the cut-out failed.
  reason?: string;
  fetchesModel?: boolean;
  refusal?: "angle" | "shape" | "size" | null;
  camera?: FrameCamera;
  // The frame's paid button, by how it is made.
  button?: SettingButton;
  mounted?: boolean;
  take?: "none" | "take" | "approved";
  price?: { typical: number; max: number } | null;
  blocked?: string | null;
  owner?: boolean;
  failure?: string | null;
  // When the frame's latest setting ended.
  ended?: string | null;
  // The setting's own cautions, and the mount's.
  cameraAbove?: boolean;
  nextAbove?: boolean;
  oneK?: boolean;
  warnings?: MountWarning[];
  photo?: boolean;
}

const LANDED: SettingState[] = [
  "found",
  "missing",
  "ambiguous",
  "cut-off",
  "unchecked",
];

// The frame's setting as frameSettings hands it over. Cut out, with no
// setting and no take, unless said otherwise.
export function settingOf(given: Given = {}) {
  const { state = "none", mounted = false, photo = true } = given;
  const { making = null, refusal = null, camera } = given;
  const failure = given.failure ?? null;
  const cutout = {
    state: given.cutout ?? "done",
    reason: given.cutout === "failed" ? (given.reason ?? "timeout") : null,
    fetchesModel: given.fetchesModel ?? false,
  };
  const view = settingPanel({
    state,
    marker: state === "found" ? marker : null,
    url: LANDED.includes(state) ? SETTING_IMAGE : null,
    failure,
    blocked: given.blocked ?? null,
    size: SIZE,
    place: null,
    owner: given.owner ?? true,
    price: given.price === undefined ? PRICE : given.price,
    photo,
    cameraAbove: given.cameraAbove,
    nextAbove: given.nextAbove,
    oneK: given.oneK,
    ended: given.ended ?? null,
  });
  const about = {
    photo,
    setting: state,
    size: SIZE,
    productHref: "/products/pkg:PL-01",
    cutout,
    refusal,
    camera,
    button: given.button ?? ("scene" as const),
    making,
    frameBusy: false,
    take: given.take ?? "none",
    mounted,
    last: mounted
      ? {
          choices: {
            nudge: { dx: 0, dy: 0, size: 0 },
            front: "nothing" as const,
            light: "matched" as const,
          },
          warnings: given.warnings ?? [],
        }
      : null,
    fill: 1,
  };
  const mount = mountSection(about);
  return {
    ...view,
    asks: given.asks ?? false,
    cutout: photo ? cutout : null,
    refusal,
    camera,
    failure,
    size: SIZE,
    mount: mount && { ...mount, making },
    mountedTake: null,
  };
}

// What the board says of the frame meanwhile: a setting or a mount on its way
// reads as being made, over the take still on show; an approval stays.
export function viewOf(given: Given): SlotView {
  const { state = "none", making = null, take = "none" } = given;
  if (take === "approved") return { state: "approved", failed: false };
  const made =
    state === "queued" || making === "waiting"
      ? { state: "queued", composing: "waiting" }
      : state === "running"
        ? { state: "generating", composing: "running" }
        : state === "retrying"
          ? { state: "retrying", composing: "running" }
          : making === "running"
            ? { state: "mounting", composing: "running" }
            : null;
  if (made && !given.mounted) {
    return { ...made, failed: false, inBatch: true } as unknown as SlotView;
  }
  return { state: take === "take" ? "to-review" : "queued", failed: false };
}

export function composedFrame(
  given: Given = {},
  over: Partial<Parameters<typeof composedPanel>[0]> = {},
) {
  const { footer, setting } = composedPanel({
    reference: true,
    inBatch: false,
    photo: given.photo ?? true,
    cutouts: given.cutout !== "off",
    setting: settingOf(given),
    hasTake: (given.take ?? "none") !== "none",
    view: viewOf(given),
    blocked: given.blocked ?? null,
    fits: () => true,
    ask: null,
    ...over,
  });
  if (!setting) throw new Error("no setting panel");
  return { footer, setting };
}

// What can be asked for: at the foot, and in the panel as it draws itself.
export type Offer = "cutout" | "pay" | "look" | "mount";
export function footOffers({
  footer,
}: Pick<ReturnType<typeof composedFrame>, "footer">): Offer[] {
  const { action } = footer;
  if (action === null || action === "product") return [];
  return action === "make" || action === "again" ? ["pay"] : [action];
}
export function panelOffers(setting: FrameSettingView): Offer[] {
  const offers: Offer[] = [];
  if (setting.make && setting.price && !setting.held) offers.push("pay");
  if (setting.lookAgain) offers.push("look");
  if (setting.state === "found" && setting.mount?.start) offers.push("mount");
  return offers;
}

export interface Row {
  name: string;
  given: Given;
  said: string;
  offer: Offer | null;
  // The words on its button.
  button: string | null;
  // The sentence says something failed.
  fails?: boolean;
  // The way to the product's page is beside it.
  link?: boolean;
}

export const REPLACES = "It replaces this frame's take.";
export const REPLACED = "A new scene replaces this frame's take.";
export const PROMISE = "Kiln lays your photo on it when it lands.";
export const CUT_FIRST =
  "Cut out your product's photo first; it is free. Then Kiln makes the scene, at a price you see first.";
export const CUTTING =
  "Kiln is cutting out your product's photo. This page follows it.";
export const START =
  "Kiln makes the empty scene, then lays your own photo on it. You pay for the scene only.";
export const WAITS =
  "Your setting is ready and waits its turn: Kiln lays your photo on it by itself. You can leave this page.";
export const LAYING = "Your setting is ready. Kiln is laying your photo on it…";
export const NOT_LAID =
  "Your setting is ready, but Kiln could not lay your photo on it this time. The scene is paid for; trying again is free.";
export const READY =
  "Your setting is ready. Kiln lays your own photo on it at its real size, matches the light and adds a contact shadow. Free.";
export const MOUNTED = "Your product is mounted: it is this frame's take now.";
export const NOT_CUT =
  "Kiln could not cut out your product's photo: it took longer than two minutes. Try again; if it happens again, this Kiln may be short of memory.";
export const ANGLE =
  "Kiln sees this marker from an angle, and your photo was taken from the front, so it would not sit right.";
const CUT = "Cut out my photo";
const MAKE = "Make this scene";
const AGAIN = "Make another scene";
const MOUNT = "Mount my product";

const row = (
  name: string,
  given: Given,
  said: string,
  offer: Offer | null = null,
  button: string | null = null,
  more: Pick<Row, "fails" | "link"> = {},
): Row => ({ name, given, said, offer, button, ...more });

const UNUSABLE: [string, Given][] = [
  ["no setting", { state: "none" }],
  ["the setting was canceled", { state: "canceled" }],
  ["the setting failed", { state: "failed", failure: "It broke." }],
  ["no marker in the setting", { state: "missing" }],
  ["more than one marker", { state: "ambiguous" }],
  ["the marker is cut off", { state: "cut-off" }],
  ["the marker was not looked at", { state: "unchecked" }],
  ["the marker cannot take the photo", { state: "found", refusal: "shape" }],
];

// The cut-out by the setting: one case per row.
export const ROWS: Row[] = [
  row(
    "cut-outs are off",
    { cutout: "off" },
    "Set this frame to Generated to make it now.",
  ),
  row(
    "cut-outs are off, the setting is ready",
    { cutout: "off", state: "found" },
    "Set this frame to Generated to make it now.",
  ),
  ...UNUSABLE.map(([name, given]) =>
    row(
      `never cut out, ${name}`,
      { ...given, cutout: "none" },
      CUT_FIRST,
      "cutout",
      CUT,
    ),
  ),
  row(
    "never cut out, the setting is ready",
    { cutout: "none", state: "found" },
    "Your setting is ready. Cut out your product's photo; it is free. Then lay it on the scene, free too.",
    "cutout",
    CUT,
  ),
  row("waiting to be cut out", { cutout: "queued" }, CUTTING),
  row("being cut out", { cutout: "running" }, CUTTING),
  row(
    "the cut-out failed",
    { cutout: "failed", reason: "timeout" },
    NOT_CUT,
    "cutout",
    "Try again",
    { fails: true, link: true },
  ),
  row(
    "the cut-out failed because of the photo",
    { cutout: "failed", reason: "photo" },
    "Kiln could not cut out your product's photo: it cannot open this photo. On the product's page, replace it with a PNG, JPEG or WebP of at most 8000 px on its longer side, and save.",
    null,
    null,
    { fails: true, link: true },
  ),
  row(
    "the setting is queued and asks for its mount",
    { state: "queued", asks: true },
    `In the queue. You can leave this page. ${PROMISE}`,
  ),
  row(
    "the setting is queued and does not ask for a mount",
    { state: "queued" },
    "In the queue. You can leave this page.",
  ),
  row(
    "the setting is being made and asks for its mount",
    { state: "running", asks: true },
    `Making the setting… ${PROMISE}`,
  ),
  row(
    "the setting is being made and does not ask for a mount",
    { state: "running" },
    "Making the setting…",
  ),
  row(
    "the setting is tried once more",
    { state: "retrying", asks: true },
    "The first try failed; Kiln is trying once more.",
  ),
  row("cut out, no setting", {}, START, "pay", MAKE),
  row(
    "cut out, the setting was canceled",
    { state: "canceled" },
    START,
    "pay",
    MAKE,
  ),
  row(
    "cut out, the setting failed",
    { state: "failed", failure: "OpenAI answered 503." },
    "The setting failed. OpenAI answered 503.",
    "pay",
    MAKE,
    { fails: true },
  ),
  row(
    "the mount waits its turn",
    { state: "found", asks: true, making: "waiting" },
    WAITS,
  ),
  row(
    "the mount is being made",
    { state: "found", asks: true, making: "running" },
    LAYING,
  ),
  row(
    "the mount failed",
    { state: "found", asks: true, making: "failed" },
    NOT_LAID,
    "mount",
    MOUNT,
    { fails: true },
  ),
  row("no mount was asked for", { state: "found" }, READY, "mount", MOUNT),
  row(
    "the mount was skipped",
    { state: "found", asks: true },
    READY,
    "mount",
    MOUNT,
  ),
  row(
    "mounted, to review",
    { state: "found", asks: true, mounted: true, take: "take" },
    MOUNTED,
    "pay",
    AGAIN,
  ),
  row(
    "seen from an angle, the camera looking down",
    { state: "found", refusal: "angle", camera: "down" },
    `${ANGLE} Set the camera to eye level, then make another scene.`,
    "pay",
    AGAIN,
  ),
  row(
    "seen from an angle, the camera at eye level",
    { state: "found", refusal: "angle", camera: "level" },
    `${ANGLE} Make another scene.`,
    "pay",
    AGAIN,
  ),
  row(
    "another shape",
    { state: "found", refusal: "shape" },
    `The marker came out a different shape from your product (${SIZE}), so your product would not fit it. Make another scene.`,
    "pay",
    AGAIN,
  ),
  row(
    "the product's size changed",
    { state: "found", refusal: "size" },
    "Your product's size changed since this setting was made; make another scene.",
    "pay",
    AGAIN,
  ),
  row(
    "no marker in the setting",
    { state: "missing" },
    "Kiln could not find the magenta marker in this setting, so it cannot tell where your product goes. Make another one; nothing more is spent until you do.",
    "pay",
    AGAIN,
  ),
  row(
    "more than one marker",
    { state: "ambiguous" },
    "Kiln found more than one magenta shape here and cannot tell which is your product's place. Make another one.",
    "pay",
    AGAIN,
  ),
  row(
    "the marker is cut off",
    { state: "cut-off" },
    "The marker runs off the edge of this setting, so your product would not fit in the frame. Make another one.",
    "pay",
    AGAIN,
  ),
  row(
    "the marker was not looked at",
    { state: "unchecked" },
    "Kiln could not look for the marker this time. Looking again is free.",
    "look",
    "Look again",
  ),
];

export function givenOf(name: string): Given {
  const found = ROWS.find((r) => r.name === name);
  if (!found) throw new Error(`no row: ${name}`);
  return found.given;
}
