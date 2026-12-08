import type { CutoutReason } from "@/lib/cutout-reasons";

// What separates a product from its background. It is handed the photo at
// SIDE x SIDE, three bytes a pixel (red, green, blue), and answers one byte a
// pixel: 255 product, 0 background, anything between at a soft edge.
export const SIDE = 1024;

export interface Segmenter {
  // What a row records as having made its mask.
  id: string;
  segment(rgb: Uint8Array): Promise<Uint8Array>;
}

// A cut-out that failed for a reason Kiln can name. The code is what the row
// keeps; a failure of this kind is final (nothing is tried again on its own).
export class CutoutFailure extends Error {
  readonly code: CutoutReason;

  constructor(code: CutoutReason, options?: { cause?: unknown }) {
    super(`cut-out failed: ${code}`, options);
    this.name = "CutoutFailure";
    this.code = code;
  }
}
