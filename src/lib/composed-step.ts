import type { MountStand } from "@/domain/frame-view";
import { toMicros } from "@/domain/generation-cost";
import type { SlotView } from "@/domain/plan";
import {
  boardFailureWords,
  CUT_OUT_FIRST,
  CUTOUT_FETCHES,
  cutoutRetries,
} from "@/lib/cutout-words";
import { IN_PROGRESS, NO_REFERENCE } from "@/lib/frame-words";
import {
  type FrameCamera,
  MOUNT_KEPT,
  MOUNT_NOT_LAID,
  MOUNT_READY,
  MOUNT_REPLACES,
  MOUNT_REPLACES_APPROVED,
  MOUNT_RUNS,
  MOUNT_START,
  MOUNT_WAITS,
  MOUNTED,
  type MountView,
  mountRefusalWords,
} from "@/lib/mount-words";
import { type PayOffer, payOffer } from "@/lib/scene-offer";
import {
  type FrameCutout,
  type FrameSettingView,
  SETTING_FAILED,
  SETTING_SAID,
  SETTING_THEN_MOUNT,
  type SettingState,
  settingOnItsWay,
} from "@/lib/setting-words";

// A composed frame's next step: cut the product's photo out (free), then make
// the scene (paid once), which Kiln finishes by laying the photo on it (free).
// The step comes from the frame's state alone and whether a paid one can run
// from the key, the limit and the price alone, so no state can offer what the
// server would refuse.

// Why it cannot be composed is said under its dial; here, only the way out.
const PHOTO_WAYS_OUT =
  "Set this frame to Generated, or add a photo on the product's page.";
const CUTOUTS_WAY_OUT = "Set this frame to Generated to make it now.";
const CUT_THEN_MAKE = `${CUT_OUT_FIRST} Then Kiln makes the scene, at a price you see first.`;
// A found marker has its scene already: only the mount is left.
const CUT_THEN_MOUNT =
  "Your setting is ready. Cut out your product's photo; it is free. Then lay it on the scene, free too.";
const CUTTING =
  "Kiln is cutting out your product's photo. This page follows it.";
const START =
  "Kiln makes the empty scene, then lays your own photo on it. You pay for the scene only.";
// Beside a paid button, whose scene is laid and becomes the frame's take.
const SCENE_REPLACES = "A new scene replaces this frame's take.";

// Beside the panel's paid button when no take is replaced, only the setting.
const SETTING_REPLACES = "Another scene replaces this setting.";

// Said of a frame whose setting has no price: its model has none pinned, is
// retired or is no longer listed.
const SETTING_NO_MODEL =
  "This frame's model cannot make a setting now; pick another under Model.";

// The paid button's words, at the foot and in the setting's panel.
export const SCENE_BUTTON = {
  make: "Make this scene",
  again: "Make another scene",
} as const;

// What the step's button does: open the product's page, cut the photo out,
// make the scene or another one (both paid), look for the marker again, or
// mount.
type ComposedAction =
  | "product"
  | "cutout"
  | "make"
  | "again"
  | "look"
  | "mount";

interface ComposedStep {
  lines: string[];
  action: ComposedAction | null;
  // The take on show can be approved, beside the step.
  approve: boolean;
  // The lines say something failed.
  failed?: boolean;
  // What becomes of the take on show: a note beside the lines, which may say
  // that something failed.
  replaces?: string;
  // What the step's button brings with it the first time.
  note?: string;
  // The photo's cut-out failed: the way to the product's page is shown too,
  // and lands on it.
  cutout?: boolean;
  // The photo is mounted and can be moved, resized or lit again, free.
  adjust?: boolean;
  // What the mount on show warns of.
  warnings?: string[];
  // What a new setting is warned of before it is paid for.
  ahead?: string[];
}

interface ComposedState {
  // The project has its reference photo.
  reference: boolean;
  // The frame's own take is in the queue.
  inBatch: boolean;
  // The product is made from a photo.
  photo: boolean;
  setting: SettingState;
  // Kiln lays the photo on the setting when it lands.
  asks: boolean;
  // How the mount Kiln makes of it stands.
  making: MountStand | null;
  // Why the setting failed, in the reader's words.
  failure: string | null;
  cutout: FrameCutout;
  // Why the found marker cannot take the photo.
  refusal: "angle" | "shape" | "size" | null;
  // Where the frame's camera is now.
  camera?: FrameCamera;
  // The product's size, as dimensionsLabel writes it.
  size: string;
  // The take on show is the photo mounted on this setting.
  mounted: boolean;
  take: boolean;
  view: SlotView;
  // The mount's warnings, and the setting's before a spend.
  warnings?: string[];
  ahead?: string[];
}

type Next = Omit<ComposedStep, "approve">;

const say = (action: ComposedStep["action"], ...lines: string[]): Next => ({
  lines,
  action,
});

// The cut-out comes before anything paid; null once it is done.
function cutoutStep(s: ComposedState): Next | null {
  const { state, reason } = s.cutout;
  const fetches = s.cutout.fetchesModel ? { note: CUTOUT_FETCHES } : {};
  const retries = cutoutRetries(reason);
  switch (state) {
    case "off":
      return say(null, CUTOUTS_WAY_OUT);
    case "none":
      return {
        ...say(
          "cutout",
          s.setting === "found" && !s.refusal ? CUT_THEN_MOUNT : CUT_THEN_MAKE,
        ),
        ...fetches,
      };
    case "queued":
    case "running":
      return say(null, CUTTING);
    case "failed":
      return {
        ...say(
          retries ? "cutout" : "product",
          `Kiln could not cut out your product's photo: ${boardFailureWords(reason)}`,
        ),
        ...(retries ? fetches : {}),
        cutout: true,
        failed: true,
      };
    case "done":
      return null;
  }
}

function foundStep(s: ComposedState): Next {
  if (s.refusal) {
    return say(
      "again",
      mountRefusalWords(s.refusal, s.size, s.camera, "scene"),
    );
  }
  if (s.mounted) {
    return {
      ...say("again", MOUNTED),
      adjust: true,
      warnings: s.warnings,
    };
  }
  return s.making === "failed"
    ? { ...say("mount", MOUNT_NOT_LAID), failed: true }
    : say("mount", MOUNT_READY);
}

function settingStep(s: ComposedState): Next {
  const said = SETTING_SAID[s.setting] ?? "";
  switch (s.setting) {
    case "found":
      return foundStep(s);
    case "missing":
    case "ambiguous":
    case "cut-off":
      return say("again", said);
    case "unchecked":
      return say("look", said);
    case "failed":
      return {
        ...say("make", SETTING_FAILED, ...(s.failure ? [s.failure] : [])),
        failed: true,
      };
    default:
      return say("make", START);
  }
}

const paid = (action: ComposedAction | null) =>
  action === "make" || action === "again";

const settled = (view: SlotView) =>
  view.state === "approved" || view.state === "delivered";

// A step that ends in another take says so over the one on show.
const replacing = (s: ComposedState, next: Next): Next =>
  s.take
    ? { ...next, replaces: paid(next.action) ? SCENE_REPLACES : MOUNT_REPLACES }
    : next;

// The first that applies: what is missing, the frame's own take, an approval,
// what is on its way, then the cut-out, then the setting and the mount.
function nextStep(s: ComposedState): Next {
  if (!s.reference) return say(null, NO_REFERENCE);
  if (s.inBatch) return say(null, IN_PROGRESS);
  if (!s.photo) return say("product", PHOTO_WAYS_OUT);
  // A take approved or delivered shows its approval and no step.
  if (settled(s.view)) return say(null);
  if (settingOnItsWay(s.setting)) {
    // A first try that failed is told as it is, with no promise after it.
    const then = s.asks && s.setting !== "retrying" ? [SETTING_THEN_MOUNT] : [];
    return say(null, SETTING_SAID[s.setting] ?? "", ...then);
  }
  // A setting that is mounted reads so, whatever its row still says.
  if (!s.mounted && (s.making === "waiting" || s.making === "running")) {
    return replacing(
      s,
      say(null, s.making === "waiting" ? MOUNT_WAITS : MOUNT_RUNS),
    );
  }
  const first = cutoutStep(s);
  if (first) return first;
  const next = settingStep(s);
  return next.action === "look" ? next : replacing(s, next);
}

function composedStep(s: ComposedState): ComposedStep {
  const next = nextStep(s);
  return {
    ...next,
    approve: s.view.state === "to-review" && !s.view.test,
    ...(paid(next.action) ? { ahead: s.ahead } : {}),
  };
}

export interface ComposedFooter extends Omit<ComposedStep, "ahead"> {
  // The price of a paid step; null for a free one.
  price: { typical: number; max: number } | null;
  // When the frame's latest setting ended: a paid step sends it back.
  ended: string | null;
  refusal: string | null;
  providers: boolean;
}

// The foot of a frame that is not composed.
export const NO_STEP: ComposedFooter = {
  lines: [],
  action: null,
  approve: false,
  price: null,
  ended: null,
  refusal: null,
  providers: false,
};

// The step with what it takes to pay for it: a paid one that cannot run keeps
// its sentence, says why and loses its button, with what it would replace; a
// free one asks for nothing.
function composedFooter(
  { ahead = [], ...step }: ComposedStep,
  pay: PayOffer,
  ended: string | null,
): ComposedFooter {
  const free = { price: null, ended, refusal: null, providers: false };
  if (!paid(step.action)) return { ...step, ...free };
  if ("refusal" in pay) {
    return { ...step, ...free, ...pay, action: null, replaces: undefined };
  }
  return {
    ...step,
    ...free,
    price: pay.price,
    warnings: [...(step.warnings ?? []), ...ahead],
  };
}

// A frame nothing was decided of yet.
const OPEN: SlotView = { state: "queued", failed: false };

// A composed frame's panel, from what the board knows of it: its footer, and
// its setting's own panel, which says and offers the same step. A take kept
// (approved or delivered) has no step at its foot: there the panel alone says
// what the frame could do next, and Kiln leaves the take as it is until then.
export function composedPanel(input: {
  reference: boolean;
  inBatch: boolean;
  photo: boolean;
  // This Kiln cuts photos out.
  cutouts?: boolean;
  setting: FrameSettingView | null;
  hasTake: boolean;
  view: SlotView;
  blocked: string | null;
  fits: (maxMicros: number) => boolean;
  ask: string | null;
}): { footer: ComposedFooter; setting: FrameSettingView | null } {
  const { reference, inBatch, photo, setting, hasTake, view } = input;
  const { cutouts = true, blocked, fits, ask } = input;
  const cutout = setting?.cutout ?? {
    state: cutouts ? ("none" as const) : ("off" as const),
    reason: null,
    fetchesModel: false,
  };
  const price = setting?.price;
  const pay = payOffer({
    quote: price
      ? {
          typicalMicros: toMicros(price.typical),
          maxMicros: toMicros(price.max),
        }
      : { refusal: SETTING_NO_MODEL },
    blocked,
    fits,
    ask,
  });
  const kept = settled(view);
  const state: ComposedState = {
    reference,
    inBatch,
    photo,
    setting: setting?.state ?? "none",
    // Kiln lays nothing on a kept take: a mount on its way will leave it be.
    asks: !kept && setting?.asks === true,
    making: kept ? null : (setting?.mount?.making ?? null),
    failure: setting?.failure ?? null,
    cutout,
    refusal: setting?.refusal ?? null,
    camera: setting?.camera,
    size: setting?.size ?? "",
    mounted: setting?.mount?.state === "mounted",
    take: hasTake,
    view,
    warnings: setting?.mount?.warnings,
    ahead: setting?.ahead,
  };
  const step = composedStep(state);
  const next = kept ? composedStep({ ...state, view: OPEN }) : step;
  return {
    footer: composedFooter(step, pay, setting?.ended ?? null),
    setting: setting && scenePanel(setting, next, pay, { kept, blocked }),
  };
}

// Where on the product's page a step is done, when it is done there.
function productWay({
  action,
  cutout,
}: ComposedStep): { way: "cutout" | "product" } | null {
  if (cutout || action === "cutout") return { way: "cutout" };
  return action === "product" ? { way: "product" } : null;
}

// The setting's panel of a composed frame, from its next step: the paid
// button, the second look and the mount are offered here when the foot offers
// them. The cut-out's button is the foot's alone; the panel says its sentence.
function scenePanel(
  setting: FrameSettingView,
  step: ComposedStep,
  pay: PayOffer,
  { kept, blocked }: { kept: boolean; blocked: string | null },
): FrameSettingView {
  const mounts = step.action === "mount";
  // A kept take is not replaced by a scene alone, so another can be asked for
  // beside the mount.
  const buys =
    step.action === "make"
      ? "make"
      : step.action === "again" || (kept && mounts)
        ? "again"
        : null;
  const sells = buys !== null && !("refusal" in pay);
  const refusal = buys && "refusal" in pay ? pay.refusal : null;
  // The note the panel shows beside its paid button is its last line.
  const own = setting.replaces ? setting.lines.slice(0, -1) : setting.lines;
  const lines = buys ? own : own.filter((line) => line !== blocked);
  const note = sells
    ? ((kept ? null : step.replaces) ??
      (setting.replaces ? SETTING_REPLACES : null))
    : null;
  const unsaid = (words: string[]) => words.filter((w) => !lines.includes(w));
  return {
    ...setting,
    mounts: true,
    lines: note ? [...lines, note] : lines,
    replaces: Boolean(note),
    make: sells ? SCENE_BUTTON[buys] : null,
    held: sells
      ? null
      : refusal
        ? { lines: unsaid([refusal]), failed: true }
        : {
            lines: setting.mount ? [] : unsaid(step.lines),
            failed: step.failed === true,
            // The mount section has its own way there.
            ...(kept && !setting.mount ? productWay(step) : {}),
          },
    lookAgain: step.action === "look",
    providers: refusal ? setting.providers : null,
    mount: setting.mount && sceneMount(setting.mount, step, kept),
  };
}

// Its mount section: the step's sentence, and the start when it is the step.
function sceneMount(
  mount: MountView,
  step: ComposedStep,
  kept: boolean,
): MountView {
  const { action, replaces } = step;
  const start = action === "mount" ? MOUNT_START : null;
  if (kept) {
    // With no step at the foot, the section keeps its own words and its own
    // way to the cut-out.
    return start
      ? {
          ...mount,
          state: "ready",
          lines: [MOUNT_KEPT],
          start,
          replaces: MOUNT_REPLACES_APPROVED,
        }
      : { ...mount, start };
  }
  return {
    ...mount,
    state: step.adjust
      ? "mounted"
      : step.failed
        ? "failed"
        : start
          ? "ready"
          : paid(action)
            ? "refused"
            : "busy",
    // What it replaces is said beside the button, when there is one.
    lines: replaces && action === null ? [...step.lines, replaces] : step.lines,
    start,
    replaces: start ? (replaces ?? null) : null,
    cutoutHref: null,
  };
}
