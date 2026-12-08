import { mockDelay } from "@/providers/mode";
import { MASK_BYTES, type Segmenter, SIDE } from "@/server/cutout/segmenter";

// The stand-in of mock runs and tests: the same mask for every photo, an
// ellipse over the centre with a soft edge. Nothing is fetched or loaded.

const RADIUS = 0.38;
const SOFT = 0.06;

let ellipse: Uint8Array | null = null;

function centreEllipse(): Uint8Array {
  const mask = new Uint8Array(MASK_BYTES);
  const half = (SIDE - 1) / 2;
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const distance = Math.hypot((x - half) / SIDE, (y - half) / SIDE);
      const kept = (RADIUS + SOFT / 2 - distance) / SOFT;
      mask[y * SIDE + x] = Math.round(Math.min(1, Math.max(0, kept)) * 255);
    }
  }
  return mask;
}

export const fakeSegmenter: Segmenter = {
  id: "fake",
  segment: async () => {
    // As long as the other stubs, so the busy state can be seen.
    await mockDelay();
    ellipse ??= centreEllipse();
    return ellipse.slice();
  },
};
