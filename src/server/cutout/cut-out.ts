import { maskPng, readPhoto } from "@/server/cutout/photo";
import type { Segmenter } from "@/server/cutout/segmenter";

export interface CutOut {
  // The mask: a grey PNG of the photo's own size as shown.
  png: Uint8Array;
  width: number;
  height: number;
}

// One photo to its mask. No database and no storage: the photo's bytes are
// only read.
export async function cutOutPhoto(
  bytes: Uint8Array,
  segmenter: Segmenter,
  options?: { signal?: AbortSignal },
): Promise<CutOut> {
  const photo = await readPhoto(bytes);
  const grey = await segmenter.segment(photo.rgb, options);
  return {
    png: await maskPng(grey, photo.width, photo.height),
    width: photo.width,
    height: photo.height,
  };
}
