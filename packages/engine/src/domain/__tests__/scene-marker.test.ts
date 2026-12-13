import { describe, expect, it } from "vitest";
import type { MarkerFinding } from "@/domain/marker-pixels";
import {
  FINDER_ID,
  MARKER_COLOUR,
  MarkerAsk,
  markerAsk,
  markerRecord,
  readSceneMarker,
  SceneMarker,
  uncheckedMarker,
} from "@/domain/scene-marker";
import { CUTTING_BOARD } from "./fixtures/cutting-board";
import { DOOR_TAG } from "./fixtures/door-tag";
import { PLATE_ON_BASE } from "./fixtures/plate-on-base";

const AT = "2026-12-12T10:00:00.000Z";

const found: MarkerFinding = {
  status: "found",
  others: 0,
  found: {
    box: { x: 100, y: 200, w: 400, h: 250 },
    corners: { tl: [100, 200], tr: [499, 200], br: [499, 449], bl: [100, 449] },
    areaPx: 100_000,
    fill: 1,
  },
  mask: new Uint8Array(4),
};

describe("what a setting asks of its marker", () => {
  it("what a setting asks of its marker is the product's whole box, shape and the frame's stops", () => {
    const asked = markerAsk(
      CUTTING_BOARD,
      { camera: "eye", distance: "medium", light: "window" },
      "a kitchen counter",
    );
    expect(asked).toEqual({
      colour: "#ff00ff",
      colourName: "magenta",
      size: { w: 16, h: 10, d: 0.75, unit: "in" },
      shape: "rounded rectangle board",
      view: "front",
      camera: "eye",
      distance: "medium",
      place: "a kitchen counter",
    });
    expect(MarkerAsk.parse(asked)).toEqual(asked);
    expect(MARKER_COLOUR).toEqual({ colour: "#ff00ff", colourName: "magenta" });

    // No thickness known, no stop set, no place: nothing invented.
    const tag = markerAsk(DOOR_TAG, {}, null);
    expect(tag.size).toEqual({ w: 3, h: 1, unit: "in" });
    expect(tag.camera).toBeNull();
    expect(tag.distance).toBeNull();
    expect(tag.place).toBeNull();
    expect(tag.shape).toBe("rounded rectangle tag");

    // A product with parts: the box of the whole product, not its main part.
    expect(markerAsk(PLATE_ON_BASE, {}, null).size).toEqual({
      w: 9,
      h: 2.78,
      d: 2.25,
      unit: "in",
    });
  });
});

describe("the marker record", () => {
  const asked = markerAsk(
    CUTTING_BOARD,
    { camera: "eye" },
    "a kitchen counter",
  );
  const scene = { width: 1600, height: 2000 };

  it("a found record measures pixels per unit and the aspect asked against the aspect seen", () => {
    const record = markerRecord(
      asked,
      scene,
      found,
      "https://storage.test/masks/m.png",
      AT,
    );
    expect(record).toMatchObject({
      v: 1,
      finder: FINDER_ID,
      status: "found",
      asked,
      scene,
      others: 0,
      checkedAt: AT,
    });
    expect(FINDER_ID).toBe("colour-1");
    expect(record.found).toEqual({
      box: { x: 100, y: 200, w: 400, h: 250 },
      corners: {
        tl: [100, 200],
        tr: [499, 200],
        br: [499, 449],
        bl: [100, 449],
      },
      areaPx: 100_000,
      fill: 1,
      maskUrl: "https://storage.test/masks/m.png",
      pxPerUnit: 25,
      aspect: { asked: 1.6, seen: 1.6 },
    });
    expect(SceneMarker.parse(record)).toEqual(record);
    expect(record.why).toBeUndefined();

    const missing = markerRecord(
      asked,
      scene,
      { status: "missing", others: 0 },
      null,
      AT,
    );
    expect(missing).toMatchObject({ status: "missing", others: 0 });
    expect(missing.found).toBeUndefined();
    expect(SceneMarker.parse(missing)).toEqual(missing);

    const ambiguous = markerRecord(
      asked,
      scene,
      { status: "ambiguous", others: 2 },
      null,
      AT,
    );
    expect(ambiguous).toMatchObject({ status: "ambiguous", others: 2 });
    expect(ambiguous.found).toBeUndefined();
  });

  it("a stored record that no longer reads is null, never an error", () => {
    const record = markerRecord(
      asked,
      scene,
      found,
      "https://storage.test/masks/m.png",
      AT,
    );
    expect(readSceneMarker(record)).toEqual(record);
    expect(readSceneMarker(JSON.parse(JSON.stringify(record)))).toEqual(record);
    expect(readSceneMarker(null)).toBeNull();
    expect(readSceneMarker(undefined)).toBeNull();
    expect(readSceneMarker("found")).toBeNull();
    expect(readSceneMarker({ ...record, v: 2 })).toBeNull();
    expect(readSceneMarker({ ...record, status: "maybe" })).toBeNull();
  });

  it("an unchecked record says why and keeps what was asked", () => {
    for (const why of ["timeout", "decode", "error"] as const) {
      const record = uncheckedMarker(asked, scene, why, AT);
      expect(record).toMatchObject({
        v: 1,
        finder: FINDER_ID,
        status: "unchecked",
        why,
        asked,
        scene,
        checkedAt: AT,
      });
      expect(record.found).toBeUndefined();
      expect(SceneMarker.parse(record)).toEqual(record);
    }
    // An image whose header could not be read has no size.
    const blind = uncheckedMarker(asked, { width: 0, height: 0 }, "decode", AT);
    expect(blind.scene).toEqual({ width: 0, height: 0 });
    expect(readSceneMarker(blind)).toEqual(blind);
  });

  it("a found finding with no mask address is recorded unchecked", () => {
    const record = markerRecord(asked, scene, found, null, AT);
    expect(record).toEqual(uncheckedMarker(asked, scene, "error", AT));
  });
});
