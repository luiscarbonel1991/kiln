import type { CutoutReason } from "@/lib/cutout-reasons";

// What separates a product from its background. It is handed the photo at
// SIDE x SIDE, three bytes a pixel (red, green, blue), and answers one byte a
// pixel: 255 product, 0 background, anything between at a soft edge.
export const SIDE = 1024;
// The photo as a segmenter takes it, and the mask as it answers: the sizes
// on the server's side of the line to the cut-out process. (That process's
// own modules say them again: Node loads them unbuilt, and they import
// nothing of Kiln's.)
export const PHOTO_BYTES = SIDE * SIDE * 3;
export const MASK_BYTES = SIDE * SIDE;

export interface Segmenter {
  // What a row records as having made its mask.
  id: string;
  // The signal is the loop's way to say stop (its limit, a lost lease). A
  // segmenter that can stop does so at once; one that cannot runs on, and
  // what it makes is dropped.
  segment(
    rgb: Uint8Array,
    options?: { signal?: AbortSignal },
  ): Promise<Uint8Array>;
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
