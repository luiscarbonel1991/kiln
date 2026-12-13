import type { PixelRect } from "@/domain/qc-pixels";

// Two generated settings with a magenta marker and no product in them (GPT
// Image 2 at 1024 x 1536, text to image), committed so the marker finder is
// held to real model output, not only to drawings. Losslessly recompressed:
// every pixel equals the generated image's.
//
// Each box was measured by hand once, in the image's own pixels (origin top
// left; x and y the first marker column and row, w and h counted inclusive):
// full-size crops of each edge were looked at, and the pixel values were read
// along rows and columns across each edge. A row or column of edge pixels
// half blended into the background counts outside the box; the finder is held
// within 2 px of it on each side.
export interface SettingFixture {
  file: string;
  width: number;
  height: number;
  box: PixelRect;
  how: string;
}

export const SETTING_FIXTURES: Record<"wall" | "desk", SettingFixture> = {
  wall: {
    file: "setting-wall-magenta.png",
    width: 1024,
    height: 1536,
    // Columns 396 to 628, rows 363 to 516.
    box: { x: 396, y: 363, w: 233, h: 154 },
    how: "A card on a wall, seen square on, with small rounded corners and a soft shadow below and to the right. Row 362 and row 517 are half-blended edge rows; column 629 is solid on one row only.",
  },
  desk: {
    file: "setting-desk-magenta.png",
    width: 1024,
    height: 1536,
    // Columns 253 to 777, rows 733 to 937.
    box: { x: 253, y: 733, w: 525, h: 205 },
    how: "A card standing on a glossy wooden desk, seen from a little above, its bottom edge sloping down by about one pixel to the right, and a faint pink reflection on the wood beneath it. Row 732 and column 252 are a pale pink highlight along the top and left edges; row 938 is solid only near the right end.",
  },
};
