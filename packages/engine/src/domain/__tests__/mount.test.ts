import { describe, expect, it } from "vitest";
import {
  ASPECT_OFF_MAX,
  BAND_FILL_MAX,
  COMPOSER_ID,
  COVERING_FILL_BELOW,
  CUTOUT_SHAPE_OFF_MAX,
  EDGE_SKEW_MAX,
  FIRST_CHOICES,
  GAIN_RANGE,
  LIGHT_BRIGHTEST_SHARE,
  MountChoices,
  MountNudge,
  MountRecord,
  markerRefusal,
  mountWarnings,
  NUDGE_STEP,
  OVERHANG,
  type Placement,
  placeProduct,
  readMountRecord,
  SLIVER,
  SMALL_AT_1K,
  TILT_MAX_DEG,
  TILT_MIN_DEG,
} from "@/domain/mount";
import type { PixelRect } from "@/domain/qc-pixels";
import type { SceneMarker } from "@/domain/scene-marker";

type Point = [number, number];
type Corners = { tl: Point; tr: Point; br: Point; bl: Point };

const ASK = (w: number, h: number) => ({
  colour: "#ff00ff",
  colourName: "magenta",
  size: { w, h, unit: "in" as const },
  shape: "rounded rectangle plate",
  view: "front" as const,
  camera: "eye" as const,
  distance: "medium" as const,
  place: null,
});

const cornersOf = (b: PixelRect): Corners => ({
  tl: [b.x, b.y],
  tr: [b.x + b.w - 1, b.y],
  br: [b.x + b.w - 1, b.y + b.h - 1],
  bl: [b.x, b.y + b.h - 1],
});

// A found marker as the finder records it: pxPerUnit and the aspects from
// the box, the corners those of the box unless given.
function marker(input: {
  box: PixelRect;
  asked?: { w: number; h: number };
  scene?: { width: number; height: number };
  corners?: Corners;
  fill?: number;
}): SceneMarker {
  const asked = input.asked ?? { w: 5, h: 3 };
  const box = input.box;
  return {
    v: 1,
    finder: "colour-1",
    status: "found",
    asked: ASK(asked.w, asked.h),
    scene: input.scene ?? { width: 1600, height: 2000 },
    found: {
      box,
      corners: input.corners ?? cornersOf(box),
      areaPx: box.w * box.h,
      fill: input.fill ?? 1,
      maskUrl: "https://storage.test/masks/m.png",
      pxPerUnit: box.w / asked.w,
      aspect: { asked: asked.w / asked.h, seen: box.w / box.h },
    },
    others: 0,
    checkedAt: "2026-12-13T10:00:00.000Z",
  };
}

// The corners of a box turned by `deg` about its centre (y down, so a
// positive turn lowers the right side).
function turned(b: PixelRect, deg: number): Corners {
  const cx = b.x + (b.w - 1) / 2;
  const cy = b.y + (b.h - 1) / 2;
  const t = (deg * Math.PI) / 180;
  const at = ([x, y]: Point): Point => [
    cx + (x - cx) * Math.cos(t) - (y - cy) * Math.sin(t),
    cy + (x - cx) * Math.sin(t) + (y - cy) * Math.cos(t),
  ];
  const c = cornersOf(b);
  return { tl: at(c.tl), tr: at(c.tr), br: at(c.br), bl: at(c.bl) };
}

// The quad's centre in continuous pixels (a pixel's centre is at +0.5).
const quadCentre = (c: Corners): Point => [
  (c.tl[0] + c.tr[0] + c.br[0] + c.bl[0]) / 4 + 0.5,
  (c.tl[1] + c.tr[1] + c.br[1] + c.bl[1]) / 4 + 0.5,
];

const ZERO = { dx: 0, dy: 0, size: 0 };
const near = (got: number, want: number, tolerance: number) =>
  expect(Math.abs(got - want)).toBeLessThanOrEqual(tolerance);

// The spike's two committed settings, as this run's plan measured them
// (GPT Image 2, 1024 x 1536): the wall card asked 5 x 3 in, the desk card
// 8 x 2 in standing on its long edge.
const WALL = marker({
  box: { x: 396, y: 362, w: 234, h: 156 },
  corners: { tl: [399, 364], tr: [628, 366], br: [624, 516], bl: [398, 515] },
  asked: { w: 5, h: 3 },
  scene: { width: 1024, height: 1536 },
});
const DESK = marker({
  box: { x: 253, y: 733, w: 525, h: 206 },
  corners: { tl: [254, 733], tr: [777, 734], br: [775, 937], bl: [256, 936] },
  asked: { w: 8, h: 2 },
  scene: { width: 1024, height: 1536 },
});

describe("the mount's constants", () => {
  it("are the spec's", () => {
    expect(COMPOSER_ID).toBe("mount-1");
    expect(OVERHANG).toBe(1.03);
    expect(EDGE_SKEW_MAX).toBe(0.04);
    expect(ASPECT_OFF_MAX).toBe(0.12);
    expect(BAND_FILL_MAX).toBe(0.06);
    expect(SLIVER).toEqual({ px: 3, productShare: 0.006 });
    expect(LIGHT_BRIGHTEST_SHARE).toBe(0.05);
    expect(TILT_MIN_DEG).toBe(0.5);
    expect(TILT_MAX_DEG).toBe(8);
    expect(CUTOUT_SHAPE_OFF_MAX).toBe(0.08);
    expect(GAIN_RANGE).toEqual({ min: 0.85, max: 1.15 });
    expect(COVERING_FILL_BELOW).toBe(0.97);
    expect(NUDGE_STEP).toBe(0.02);
    expect(SMALL_AT_1K).toEqual({
      longSideAtMost: 1536,
      markerShareBelow: 0.25,
    });
  });
});

describe("placeProduct", () => {
  // A 1600 x 2000 setting onto a 2000 x 2500 canvas: a cover scale of 1.25,
  // nothing cropped.
  const scene = { width: 1600, height: 2000 };
  const canvas = { width: 2000, height: 2500 };
  const box = { x: 600, y: 700, w: 400, h: 240 };
  const cutoutBox = { x: 40, y: 30, w: 2000, h: 1200 };

  it("the product's width is the asked width times pxPerUnit, carried to the canvas, times 1.03 and the size nudge, within 1 px; its height keeps the cut-out's aspect within 0.5 %", () => {
    const m = marker({ box, scene });
    for (const size of [0, 0.1, -0.2, 0.3]) {
      const p = placeProduct({
        marker: m,
        cutoutBox,
        canvas,
        nudge: { dx: 0, dy: 0, size },
      });
      const pxPerUnit = 400 / 5;
      expect(p.pxPerUnit).toBeCloseTo(pxPerUnit, 6);
      expect(p.canvasScale).toBeCloseTo(1.25, 6);
      near(p.productPx.w, 5 * pxPerUnit * 1.25 * 1.03 * (1 + size), 1);
      const aspect = p.productPx.w / p.productPx.h;
      near(aspect / (2000 / 1200), 1, 0.005);
      // Canvas pixels per photo pixel.
      near(p.photoScale, p.productPx.w / cutoutBox.w, 0.002);
    }
  });

  it("a marker drawn taller or wider than asked never makes the product larger: its width stays the asked width at the marker's scale and its height the cut-out's", () => {
    // Asked 5 x 3; drawn 20 % taller, then 10 % wider than that aspect.
    const taller = marker({ box: { ...box, h: 288 }, scene });
    const asked = marker({ box, scene });
    const tall = placeProduct({
      marker: taller,
      cutoutBox,
      canvas,
      nudge: ZERO,
    });
    const right = placeProduct({
      marker: asked,
      cutoutBox,
      canvas,
      nudge: ZERO,
    });
    near(tall.productPx.w, right.productPx.w, 1);
    near(tall.productPx.h, right.productPx.h, 1);
    expect(tall.productPx.h).toBeLessThan(288 * 1.25);
    // A cut-out the shape asked for, on a marker the right shape: the
    // product overhangs the marker by 3 % on its width and height.
    const exact = placeProduct({
      marker: asked,
      cutoutBox: { x: 0, y: 0, w: 1500, h: 900 },
      canvas,
      nudge: ZERO,
    });
    near(exact.productPx.w, 400 * 1.25 * 1.03, 1);
    near(exact.productPx.h, 240 * 1.25 * 1.03, 1);
  });

  it("its centre is the quad's centre on the canvas plus the nudge in marker widths and heights, within 1 px", () => {
    const m = marker({ box, scene });
    const [cx, cy] = quadCentre(cornersOf(box));
    for (const nudge of [
      ZERO,
      { dx: 0.1, dy: 0, size: 0 },
      { dx: -0.06, dy: 0.04, size: 0.1 },
      { dx: 0.5, dy: -0.5, size: 0 },
    ]) {
      const p = placeProduct({ marker: m, cutoutBox, canvas, nudge });
      near(p.centre[0], cx * 1.25 + nudge.dx * box.w * 1.25, 1);
      near(p.centre[1], cy * 1.25 + nudge.dy * box.h * 1.25, 1);
    }
    expect(
      placeProduct({ marker: m, cutoutBox, canvas, nudge: ZERO }).crop,
    ).toEqual({ x: 0, y: 0, w: 1600, h: 2000 });
  });

  it("a setting cover-cropped to the canvas carries the centre through the crop", () => {
    // The wall (2:3) onto Etsy's 4:5: scaled by 2000 / 1024, the top and
    // bottom 250 canvas px cropped away.
    const p = placeProduct({
      marker: WALL,
      cutoutBox,
      canvas,
      nudge: ZERO,
    });
    const s = 2000 / 1024;
    expect(p.canvasScale).toBeCloseTo(s, 4);
    const [cx, cy] = quadCentre(WALL.found?.corners as Corners);
    near(p.centre[0], cx * s, 1);
    near(p.centre[1], cy * s - 250, 1);
    near(p.crop.x, 0, 1);
    near(p.crop.y, 250 / s, 1);
    near(p.crop.w, 1024, 1);
    near(p.crop.h, 2500 / s, 1);
    // The wall at its real width: 5 in at 46.8 px a unit, on the canvas.
    near(p.productPx.w, 5 * 46.8 * s * 1.03, 1);
    expect(p.tiltDeg).toBe(0);
  });

  it("edges leaning 2 degrees give a tilt of 2 +/- 0.2; 0.4 degrees gives none", () => {
    const lean = (deg: number) =>
      placeProduct({
        marker: marker({ box, scene, corners: turned(box, deg) }),
        cutoutBox,
        canvas,
        nudge: ZERO,
      }).tiltDeg;
    near(Math.abs(lean(2)), 2, 0.2);
    near(Math.abs(lean(-2)), 2, 0.2);
    // The other way round turns the other way.
    expect(Math.sign(lean(2))).toBe(-Math.sign(lean(-2)));
    expect(lean(0.4)).toBe(0);
    expect(lean(-0.4)).toBe(0);
    expect(lean(0)).toBe(0);
  });
});

describe("markerRefusal", () => {
  const scene = { width: 1600, height: 2000 };
  const box = { x: 600, y: 700, w: 400, h: 240 };

  it("a frontal marker of the asked shape can take a front photo", () => {
    expect(markerRefusal(marker({ box, scene }))).toBeNull();
  });

  it("a quad whose top and bottom, or left and right, differ by more than 4 %, or tilted past 8 degrees, is seen from an angle", () => {
    const c = cornersOf(box);
    // The bottom edge 5 % shorter than the top: a trapezoid seen from above.
    const trapezoid: Corners = {
      ...c,
      bl: [c.bl[0] + 10, c.bl[1]],
      br: [c.br[0] - 10, c.br[1]],
    };
    expect(markerRefusal(marker({ box, scene, corners: trapezoid }))).toBe(
      "angle",
    );
    // The right edge 5 % shorter than the left.
    const sideways: Corners = {
      ...c,
      tr: [c.tr[0], c.tr[1] + 6],
      br: [c.br[0], c.br[1] - 6],
    };
    expect(markerRefusal(marker({ box, scene, corners: sideways }))).toBe(
      "angle",
    );
    // 3 % apart passes.
    const slight: Corners = {
      ...c,
      bl: [c.bl[0] + 6, c.bl[1]],
      br: [c.br[0] - 6, c.br[1]],
    };
    expect(markerRefusal(marker({ box, scene, corners: slight }))).toBeNull();
    // Turned 9 degrees in the picture's plane.
    expect(markerRefusal(marker({ box, scene, corners: turned(box, 9) }))).toBe(
      "angle",
    );
    expect(
      markerRefusal(marker({ box, scene, corners: turned(box, 6) })),
    ).toBeNull();
  });

  it("a marker whose seen aspect is more than 12 % from the asked one is out of shape; 11.9 % is not", () => {
    // Asked 5 x 3 (1.667). A box 1000 px wide, its height giving a seen
    // aspect 11.9 % and 12.1 % off, narrower then wider (box and record
    // agree).
    const seen = (h: number) =>
      marker({ box: { x: 300, y: 600, w: 1000, h }, scene });
    const off = (h: number) => Math.abs(1000 / h / (5 / 3) - 1);
    for (const [h, refused] of [
      [681, false],
      [683, true],
      [536, false],
      [535, true],
    ] as const) {
      expect(off(h) > 0.12).toBe(refused);
      expect(markerRefusal(seen(h))).toBe(refused ? "shape" : null);
    }
    expect(markerRefusal(seen(860))).toBe("shape");
    expect(markerRefusal(seen(630))).toBeNull();
  });

  it("the committed wall setting's marker, as measured (10 % off), passes both checks; the desk's (36 % off) passes the angle check and is out of shape", () => {
    expect(markerRefusal(WALL)).toBeNull();
    expect(markerRefusal(DESK)).toBe("shape");
  });

  it("a marker that was not found has nothing to mount on", () => {
    const missing = { ...marker({ box, scene }), status: "missing" as const };
    delete (missing as { found?: unknown }).found;
    expect(markerRefusal(missing)).toBe("none");
  });
});

describe("mountWarnings", () => {
  const placement = (over: Partial<Placement> = {}): Placement => ({
    centre: [1000, 1100],
    tiltDeg: 0,
    productPx: { w: 515, h: 309 },
    pxPerUnit: 80,
    canvasScale: 1.25,
    photoScale: 0.26,
    crop: { x: 0, y: 0, w: 1600, h: 2000 },
    ...over,
  });
  const m = marker({
    box: { x: 600, y: 700, w: 400, h: 240 },
    scene: { width: 1600, height: 2000 },
  });

  it("a cut-out box more than 8 % from the product's w / h warns cutout-shape", () => {
    const warn = (cutoutBox: PixelRect) =>
      mountWarnings({
        marker: m,
        placement: placement(),
        cutoutBox,
        magentaShows: false,
      });
    // 5 x 3 is 1.667: 1.5 is 10 % off, 1.55 is 7 % off.
    expect(warn({ x: 0, y: 0, w: 1500, h: 1000 })).toContain("cutout-shape");
    expect(warn({ x: 0, y: 0, w: 1550, h: 1000 })).not.toContain(
      "cutout-shape",
    );
    expect(warn({ x: 0, y: 0, w: 2000, h: 1200 })).toEqual([]);
    // An ellipse in a square photo (the stand-in's mask).
    expect(warn({ x: 0, y: 0, w: 900, h: 900 })).toContain("cutout-shape");
  });

  it("photoScale over 1 warns soft-photo; a 1536 px setting whose marker is under a quarter of its width warns small-at-1k; the wall's 0.229 does", () => {
    const cutoutBox = { x: 0, y: 0, w: 2000, h: 1200 };
    expect(
      mountWarnings({
        marker: m,
        placement: placement({ photoScale: 1.4 }),
        cutoutBox,
        magentaShows: false,
      }),
    ).toEqual(["soft-photo"]);
    expect(
      mountWarnings({
        marker: m,
        placement: placement({ photoScale: 1 }),
        cutoutBox,
        magentaShows: false,
      }),
    ).toEqual([]);
    // The wall: a 1024 x 1536 setting, its marker 234 px of 1024.
    expect(
      mountWarnings({
        marker: WALL,
        placement: placement(),
        cutoutBox,
        magentaShows: false,
      }),
    ).toEqual(["small-at-1k"]);
    // The desk's marker is half its width: no warning.
    expect(
      mountWarnings({
        marker: { ...DESK, asked: ASK(5, 3) },
        placement: placement(),
        cutoutBox,
        magentaShows: false,
      }),
    ).toEqual([]);
    // A 2K setting with a small marker: no warning.
    expect(
      mountWarnings({
        marker: marker({
          box: { x: 600, y: 700, w: 300, h: 180 },
          scene: { width: 1600, height: 2000 },
        }),
        placement: placement(),
        cutoutBox,
        magentaShows: false,
      }),
    ).toEqual([]);
  });

  it("magenta that shows is a warning of its own", () => {
    expect(
      mountWarnings({
        marker: m,
        placement: placement(),
        cutoutBox: { x: 0, y: 0, w: 2000, h: 1200 },
        magentaShows: true,
      }),
    ).toEqual(["magenta-shows"]);
  });
});

describe("the maker's choices", () => {
  it("a nudge outside its bounds or not a multiple of 0.01 does not parse; 0.06 reached by three 0.02 steps in hundredths does", () => {
    for (const ok of [
      { dx: 0, dy: 0, size: 0 },
      { dx: 0.5, dy: -0.5, size: 0.3 },
      { dx: -0.5, dy: 0.5, size: -0.3 },
      { dx: 0.02, dy: -0.04, size: 0.1 },
      { dx: (2 + 2 + 2) / 100, dy: 0, size: 0 },
      { dx: 0.02 + 0.02 + 0.02, dy: 0, size: 0 },
    ]) {
      expect(MountNudge.safeParse(ok).success).toBe(true);
    }
    for (const bad of [
      { dx: 0.51, dy: 0, size: 0 },
      { dx: 0, dy: -0.51, size: 0 },
      { dx: 0, dy: 0, size: 0.31 },
      { dx: 0, dy: 0, size: -0.31 },
      { dx: 0.015, dy: 0, size: 0 },
      { dx: 0, dy: 0.001, size: 0 },
      { dx: 0, dy: 0, size: 0.123 },
      { dx: 0, dy: 0 },
      { dx: 0, dy: 0, size: 0, extra: 1 },
      { dx: "0.1", dy: 0, size: 0 },
      { dx: Number.NaN, dy: 0, size: 0 },
    ]) {
      expect(MountNudge.safeParse(bad).success).toBe(false);
    }
  });

  it("the choices are a nudge, what stands in front and the light; a new setting starts from zero, nothing in front, matched light", () => {
    expect(FIRST_CHOICES).toEqual({
      nudge: { dx: 0, dy: 0, size: 0 },
      front: "nothing",
      light: "matched",
    });
    expect(MountChoices.parse(FIRST_CHOICES)).toEqual(FIRST_CHOICES);
    expect(
      MountChoices.safeParse({
        ...FIRST_CHOICES,
        front: "covering",
        light: "photo",
      }).success,
    ).toBe(true);
    for (const bad of [
      { ...FIRST_CHOICES, front: "everything" },
      { ...FIRST_CHOICES, light: "studio" },
      { ...FIRST_CHOICES, outputUrl: "https://storage.test/x.png" },
      { nudge: FIRST_CHOICES.nudge, front: "nothing" },
    ]) {
      expect(MountChoices.safeParse(bad).success).toBe(false);
    }
  });
});

// The record a mounted take keeps, as the spec writes it.
const RECORD = {
  v: 1,
  composer: "mount-1",
  setting: {
    jobId: "job-1",
    model: { provider: "openai", model: "gpt-image-2" },
    costMicros: 61_000,
  },
  cutout: {
    id: "cutout-1",
    segmenter: "birefnet-lite@de15b22",
    photoUrl: "https://storage.test/products/plate.png",
  },
  product: { hash: "hash-1", size: { w: 5, h: 3, d: 0.25, unit: "in" } },
  scene: { width: 1024, height: 1536 },
  canvas: { width: 2000, height: 2500 },
  placement: {
    centre: [1000, 1097],
    tiltDeg: 0,
    productPx: { w: 471, h: 283 },
    pxPerUnit: 46.8,
    photoScale: 0.235,
    overhang: 1.03,
  },
  nudge: { dx: 0, dy: 0, size: 0 },
  front: "nothing",
  light: { mode: "matched", gain: [1.012, 1.004, 0.984] },
  shadow: { radiusPx: 6, opacity: 0.3 },
  residual: { filledPx: 2448, magentaPx: 0 },
  warnings: ["small-at-1k"],
  mountedAt: "2026-12-13T10:00:00.000Z",
};

describe("the mount record", () => {
  it("a record as the spec writes it parses; one with a missing field reads null, not an error", () => {
    expect(MountRecord.parse(RECORD)).toEqual(RECORD);
    expect(readMountRecord(RECORD)).toEqual(RECORD);
    expect(readMountRecord(JSON.parse(JSON.stringify(RECORD)))).toEqual(RECORD);
    // A setting whose cost was not measured, a product from before versions.
    const unmeasured = {
      ...RECORD,
      setting: { ...RECORD.setting, costMicros: null },
      product: { ...RECORD.product, hash: null },
      front: "covering",
      light: { mode: "photo", gain: [1, 1, 1] },
    };
    expect(readMountRecord(unmeasured)).toEqual(unmeasured);
    for (const key of Object.keys(RECORD)) {
      const missing: Record<string, unknown> = { ...RECORD };
      delete missing[key];
      expect(readMountRecord(missing)).toBeNull();
    }
    expect(readMountRecord(null)).toBeNull();
    expect(readMountRecord("mounted")).toBeNull();
    expect(readMountRecord({ ...RECORD, v: 2 })).toBeNull();
    expect(readMountRecord({ ...RECORD, front: "behind" })).toBeNull();
    expect(
      readMountRecord({
        ...RECORD,
        light: { mode: "studio", gain: [1, 1, 1] },
      }),
    ).toBeNull();
  });

  it("the warnings are the four the spec names", () => {
    const all = ["soft-photo", "small-at-1k", "magenta-shows", "cutout-shape"];
    expect(readMountRecord({ ...RECORD, warnings: all })?.warnings).toEqual(
      all,
    );
    expect(readMountRecord({ ...RECORD, warnings: [] })?.warnings).toEqual([]);
    expect(readMountRecord({ ...RECORD, warnings: ["blurry"] })).toBeNull();
  });
});
