import { CUTOUTS_OFF } from "@/lib/cutout-words";

// What the board says of a frame's realism, Composed or Generated.

const NO_PLACE =
  "Composed needs a frame set in a place; the model draws this one.";
export const NO_PHOTO =
  "Composed needs a product made from a photo; this one has none.";

// Why a frame cannot be set to Composed, or null when it can: the frame's own
// reason first, then the product's, then this Kiln's. The board and the
// server ask the same.
export function composedBar(can: {
  // The frame is set in a place (takesPlace).
  place: boolean;
  // The product is made from a photo.
  photo: boolean;
  // This Kiln cuts photos out.
  cutouts: boolean;
}): string | null {
  if (!can.place) return NO_PLACE;
  if (!can.photo) return NO_PHOTO;
  return can.cutouts ? null : CUTOUTS_OFF;
}
