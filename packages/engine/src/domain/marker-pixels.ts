// The setting's marker found by its colour: pure, pixels in, numbers out.

import type { PixelRect } from "@/domain/qc-pixels";

type Point = [number, number];

export interface MarkerFinding {
  status: "found" | "missing" | "ambiguous" | "cut-off";
  // Other magenta shapes above the noise floor, left out of the marker.
  others: number;
  found?: {
    box: PixelRect;
    corners: { tl: Point; tr: Point; br: Point; bl: Point };
    areaPx: number;
    fill: number;
  };
  // width*height, 255 = visible marker; present only when found.
  mask?: Uint8Array;
}
