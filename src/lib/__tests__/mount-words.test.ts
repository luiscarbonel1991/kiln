import { describe, expect, it } from "vitest";
import { CUTOUTS_OFF, failureWords } from "@/lib/cutout-words";
import {
  type MountView,
  mountRefusalWords,
  mountSection,
} from "@/lib/mount-words";

// What the "Your product on it" section says in each state: a pure function
// of what the server knows, with nothing of a job, a mask, a photo address or
// a record in it. It takes no reader: an owner and a member read the same
// words in every state.

const INTRO =
  "Kiln lays your own photo over the marker at its real size, matches the light and adds a contact shadow. Free.";
const START = "Mount my product";
const REPLACES = "It replaces this frame's take.";
const REPLACES_APPROVED =
  "It replaces this frame's approved take; you approve the new one.";
const PRODUCT = "/products/product-1";

type Input = Parameters<typeof mountSection>[0];

// A photo product's frame whose setting's marker was found, its photo cut
// out, nothing mounted yet and nothing in the frame.
const base: Input = {
  photo: true,
  setting: "found",
  size: "5 x 3 in",
  productHref: PRODUCT,
  cutout: { state: "done", reason: null },
  refusal: null,
  frameBusy: false,
  take: "none",
  mounted: false,
  last: null,
  fill: 1,
  making: null,
};

const section = (over: Partial<Input> = {}): MountView => {
  const view = mountSection({ ...base, ...over });
  if (!view) throw new Error("no section");
  return view;
};

const LAST = {
  choices: {
    nudge: { dx: 0.06, dy: -0.02, size: 0.04 },
    front: "nothing" as const,
    light: "photo" as const,
  },
  warnings: [] as (
    | "soft-photo"
    | "small-at-1k"
    | "magenta-shows"
    | "cutout-shape"
  )[],
};

describe("the mount section's words", () => {
  it("with cut-outs off on this Kiln it says so and offers nothing", () => {
    const view = section({ cutout: { state: "off", reason: null } });
    expect(view.state).toBe("off");
    expect(view.lines).toEqual([CUTOUTS_OFF]);
    expect(view.start).toBeNull();
    expect(view.cutoutHref).toBeNull();
    expect(view.steps).toBe(false);
  });

  it("with no cut-out it says where to make one, free, with a link to the product", () => {
    const view = section({ cutout: { state: "none", reason: null } });
    expect(view.state).toBe("no-cutout");
    expect(view.lines).toEqual([
      "Kiln mounts your product's own photo here once it is cut out. Cut it out on its page; it is free.",
    ]);
    expect(view.cutoutHref).toBe(PRODUCT);
    expect(view.start).toBeNull();
  });

  it("while the photo is cut out it says to come back, with the link", () => {
    for (const state of ["queued", "running"] as const) {
      const view = section({ cutout: { state, reason: null } });
      expect(view.state).toBe("cutting");
      expect(view.lines).toEqual([
        "Your product's photo is being cut out. Come back to mount it when it is done.",
      ]);
      expect(view.cutoutHref).toBe(PRODUCT);
      expect(view.start).toBeNull();
    }
  });

  it("a failed cut-out says why in the cut-out's own words, and to try again on its page", () => {
    for (const reason of ["timeout", "photo", "nobody-knows"]) {
      const view = section({ cutout: { state: "failed", reason } });
      expect(view.state).toBe("cutout-failed");
      expect(view.lines).toEqual([
        `Kiln could not cut out your product's photo: ${failureWords(reason)} Try again on its page.`,
      ]);
      expect(view.cutoutHref).toBe(PRODUCT);
      expect(view.start).toBeNull();
    }
  });

  it("ready, with no take, a take or an approved take: the intro, the button and what it replaces", () => {
    const none = section();
    expect(none.state).toBe("ready");
    expect(none.lines).toEqual([INTRO]);
    expect(none.start).toBe(START);
    expect(none.replaces).toBeNull();

    const take = section({ take: "take" });
    expect(take.lines).toEqual([INTRO]);
    expect(take.start).toBe(START);
    expect(take.replaces).toBe(REPLACES);

    const approved = section({ take: "approved" });
    expect(approved.start).toBe(START);
    expect(approved.replaces).toBe(REPLACES_APPROVED);
  });

  it("a marker seen from an angle or out of shape says why, with no mount button", () => {
    // The frame's camera looks down: that is what to change.
    const angle = section({ refusal: "angle", camera: "down" });
    expect(angle.state).toBe("refused");
    expect(angle.lines).toEqual([
      "Kiln sees this marker from an angle, and your photo was taken from the front, so it would not sit right. Set the camera to eye level, then make another setting.",
    ]);
    expect(angle.start).toBeNull();

    const shape = section({ refusal: "shape", size: "8 x 2 in" });
    expect(shape.state).toBe("refused");
    expect(shape.lines).toEqual([
      "The marker came out a different shape from your product (8 x 2 in), so your product would not fit it. Make another setting.",
    ]);
    expect(shape.start).toBeNull();
  });

  it("with the camera at eye level it does not say to set it", () => {
    const view = section({ refusal: "angle", camera: "level" });
    expect(view.state).toBe("refused");
    expect(view.lines).toEqual([
      "Kiln sees this marker from an angle, and your photo was taken from the front, so it would not sit right. Make another setting.",
    ]);
    expect(view.start).toBeNull();
  });

  it("the camera changes the words of an angle alone, and one nobody set is not blamed", () => {
    const words = (
      refusal: "angle" | "shape" | "size",
      camera?: "down" | "level",
    ) => mountRefusalWords(refusal, "5 x 3 in", camera);
    expect(words("angle", "down")).toContain("Set the camera to eye level");
    expect(words("angle")).toBe(words("angle", "level"));
    expect(words("angle")).not.toMatch(/camera/i);
    for (const refusal of ["shape", "size"] as const) {
      expect(words(refusal, "down")).toBe(words(refusal, "level"));
    }
  });

  it("every sentence that sends to the paid button names the one its frame has", () => {
    const refused = (
      refusal: "angle" | "shape" | "size",
      camera: "down" | "level",
      button?: "scene" | "setting",
    ) => section({ refusal, camera, button }).lines.join(" ");
    const magenta = (button?: "scene" | "setting") =>
      section({
        button,
        mounted: true,
        take: "take",
        last: { ...LAST, warnings: ["magenta-shows"] },
      }).warnings.join(" ");
    for (const [words, end] of [
      [(b) => refused("angle", "level", b), "Make another X."],
      [(b) => refused("angle", "down", b), "then make another X."],
      [(b) => refused("shape", "level", b), "Make another X."],
      [(b) => refused("size", "level", b), "; make another X."],
      [magenta, "or make another X."],
    ] as [(button?: "scene" | "setting") => string, string][]) {
      for (const [button, name] of [
        ["scene", "scene"],
        ["setting", "setting"],
        [undefined, "setting"],
      ] as const) {
        const said = words(button);
        expect(said.endsWith(end.replace("X", name)), said).toBe(true);
      }
    }
  });

  it("the mount Kiln makes is handed on as how far it is, and changes no word of the section's own", () => {
    for (const making of ["waiting", "running", "failed", null] as const) {
      const about = { ...base, making };
      expect(mountSection(about)).toEqual({ ...section(), making });
    }
  });

  it("a product whose size changed since the setting says so, with no mount button", () => {
    const view = section({ refusal: "size" });
    expect(view.state).toBe("refused");
    expect(view.lines).toEqual([
      "Your product's size changed since this setting was made; make another setting.",
    ]);
    expect(view.start).toBeNull();
  });

  it("a frame with a take in the queue offers no mount until it lands", () => {
    const view = section({ frameBusy: true, take: "take" });
    expect(view.lines).toEqual([
      "This frame has a take in the queue; mount your product when it lands.",
    ]);
    expect(view.start).toBeNull();
  });

  it("mounted, the take is the frame's: the steps, what stands in front (only under fill 0.97) and the light, from the last mount's choices", () => {
    const mounted = section({
      mounted: true,
      take: "take",
      last: LAST,
      fill: 0.9,
    });
    expect(mounted.state).toBe("mounted");
    expect(mounted.lines).toEqual([
      "Your product is mounted: it is this frame's take now.",
    ]);
    expect(mounted.start).toBeNull();
    expect(mounted.steps).toBe(true);
    expect(mounted.front).toBe("nothing");
    expect(mounted.light).toBe("photo");
    // In hundredths, whole numbers: steps never drift off the 0.01 grid.
    expect(mounted.nudge).toEqual({ dx: 6, dy: -2, size: 4 });
    expect(mounted.warnings).toEqual([]);

    // Nothing covers a whole marker: "Keep what covers" is not offered.
    const whole = section({
      mounted: true,
      take: "take",
      last: LAST,
      fill: 0.97,
    });
    expect(whole.front).toBeNull();
    expect(whole.light).toBe("photo");
    expect(whole.steps).toBe(true);
  });

  it("each warning has its sentence on a mounted take", () => {
    const view = section({
      mounted: true,
      take: "take",
      last: {
        ...LAST,
        warnings: [
          "cutout-shape",
          "soft-photo",
          "small-at-1k",
          "magenta-shows",
        ],
      },
    });
    expect(view.warnings).toEqual([
      "Your cut-out is not the shape of your product (5 x 3 in); check it on the product's page.",
      "Your photo has fewer pixels than its place here, so the product may look soft.",
      "This setting is 1K and your product fills less than a quarter of it; a 2K setting keeps it sharper.",
      "Magenta shows around your product here. Move it back over the marker, or make another setting.",
    ]);
  });

  it("mounted earlier but the frame shows another take now: the button again, and the steps start from the last mount", () => {
    const view = section({ mounted: false, take: "take", last: LAST });
    expect(view.state).toBe("ready");
    expect(view.lines).toEqual([INTRO]);
    expect(view.start).toBe(START);
    expect(view.replaces).toBe(REPLACES);
    expect(view.nudge).toEqual({ dx: 6, dy: -2, size: 4 });
    // A new setting starts from zero.
    expect(section({ take: "take", last: null }).nudge).toEqual({
      dx: 0,
      dy: 0,
      size: 0,
    });
  });

  it("steps, front and light are offered only once mounted", () => {
    for (const over of [
      {},
      { take: "take" as const },
      { cutout: { state: "none" as const, reason: null } },
      { refusal: "angle" as const },
      { frameBusy: true },
      { take: "take" as const, last: LAST },
    ]) {
      const view = section({ ...over, fill: 0.5 });
      expect(view.steps).toBe(false);
      expect(view.front).toBeNull();
      expect(view.light).toBeNull();
    }
  });

  it("no section for any other setting state, nor for a product not made from a photo", () => {
    for (const setting of [
      "none",
      "queued",
      "running",
      "retrying",
      "missing",
      "ambiguous",
      "cut-off",
      "unchecked",
      "failed",
      "canceled",
    ] as const) {
      expect(mountSection({ ...base, setting })).toBeNull();
    }
    expect(mountSection({ ...base, photo: false })).toBeNull();
  });

  it("the section holds nothing but its words, controls and choices", () => {
    const view = section({
      mounted: true,
      take: "take",
      last: LAST,
      fill: 0.5,
    });
    expect(Object.keys(view).sort()).toEqual(
      [
        "state",
        "lines",
        "start",
        "replaces",
        "cutoutHref",
        "steps",
        "front",
        "light",
        "nudge",
        "warnings",
        // How far the mount Kiln makes is: never its row, nor why.
        "making",
      ].sort(),
    );
  });
});
