import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cutOutPhoto } from "@/server/cutout/cut-out";
import { fakeSegmenter } from "@/server/cutout/fake";
import { maskPng, readPhoto } from "@/server/cutout/photo";
import { CutoutFailure, type Segmenter } from "@/server/cutout/segmenter";

// Real ImageMagick on photos drawn here; the segmenters are stand-ins that
// answer from the 1024 x 1024 picture they are handed.
const SIDE = 1024;

const image = (args: string[]) =>
  new Uint8Array(execFileSync("magick", args, { maxBuffer: 64 << 20 }));

const decode = (bytes: Uint8Array, format: "rgb" | "gray" | "rgba") =>
  new Uint8Array(
    execFileSync(
      "magick",
      ["-", "-auto-orient", "-depth", "8", `${format}:-`],
      {
        input: bytes,
        maxBuffer: 64 << 20,
      },
    ),
  );

// What a PNG says of itself in its header: size, bit depth and colour type
// (0 is one grey channel with no alpha).
function pngHeader(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return {
    signature: [...png.slice(1, 4)].map((c) => String.fromCharCode(c)).join(""),
    width: view.getUint32(16),
    height: view.getUint32(20),
    bitDepth: png[24],
    colourType: png[25],
  };
}

// A blue square in the top left corner of a red photo, 300 wide and 200 tall.
const PHOTO = ["-size", "300x200", "xc:#C82814", "-fill", "#1450C8", "-draw"];
const photoPng = () => image([...PHOTO, "rectangle 0,0 99,99", "png:-"]);

// The same photo as a camera held on its side saves it: the pixels as shot,
// and an EXIF orientation that says "turn me a quarter to the right".
function turnedJpeg(): Uint8Array {
  const jpeg = Buffer.from(
    image([...PHOTO, "rectangle 0,0 99,99", "-quality", "100", "jpeg:-"]),
  );
  const tiff = Buffer.from([
    ...[0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08],
    ...[0x00, 0x01],
    ...[0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0, 0],
    ...[0x00, 0x00, 0x00, 0x00],
  ]);
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(body.length + 2);
  return new Uint8Array(
    Buffer.concat([
      jpeg.subarray(0, 2),
      Buffer.from([0xff, 0xe1]),
      length,
      body,
      jpeg.subarray(2),
    ]),
  );
}

// Keeps what is blue in the picture it is handed.
const keepsBlue: Segmenter = {
  id: "test-blue",
  segment: async (rgb) => {
    const mask = new Uint8Array(SIDE * SIDE);
    for (let i = 0; i < mask.length; i++) {
      mask[i] = rgb[i * 3 + 2] > rgb[i * 3] ? 255 : 0;
    }
    return mask;
  },
};

// A ramp from black on the left to white on the right.
const ramp: Segmenter = {
  id: "test-ramp",
  segment: async () => {
    const mask = new Uint8Array(SIDE * SIDE);
    for (let i = 0; i < mask.length; i++) {
      mask[i] = Math.floor(((i % SIDE) * 255) / (SIDE - 1));
    }
    return mask;
  },
};

describe("a photo's mask", () => {
  it("the mask has the photo's width and height, one grey channel and 8 bits", async () => {
    const result = await cutOutPhoto(photoPng(), keepsBlue);
    expect({ width: result.width, height: result.height }).toEqual({
      width: 300,
      height: 200,
    });
    expect(pngHeader(result.png)).toEqual({
      signature: "PNG",
      width: 300,
      height: 200,
      bitDepth: 8,
      colourType: 0,
    });
    // 255 where the product is, 0 where the background is.
    const grey = decode(result.png, "gray");
    expect(grey).toHaveLength(300 * 200);
    expect(grey[50 * 300 + 50]).toBe(255);
    expect(grey[150 * 300 + 250]).toBe(0);
  });

  it("the segmenter is handed 1024 x 1024 pixels of red, green and blue", async () => {
    const segment = vi.fn(keepsBlue.segment);
    await cutOutPhoto(photoPng(), { id: "test-seen", segment });
    expect(segment).toHaveBeenCalledOnce();
    expect(segment.mock.calls[0][0]).toHaveLength(SIDE * SIDE * 3);

    const read = await readPhoto(photoPng());
    expect({ width: read.width, height: read.height }).toEqual({
      width: 300,
      height: 200,
    });
    expect(read.rgb).toHaveLength(SIDE * SIDE * 3);
    // The top left of the photo is the blue square, stretched with the rest.
    expect([...read.rgb.slice(0, 3)]).toEqual([0x14, 0x50, 0xc8]);
  });

  it("a photo with an EXIF rotation gets a mask as wide and as tall as it is shown", async () => {
    const result = await cutOutPhoto(turnedJpeg(), keepsBlue);
    expect({ width: result.width, height: result.height }).toEqual({
      width: 200,
      height: 300,
    });
    expect(pngHeader(result.png)).toMatchObject({ width: 200, height: 300 });
    // Shown upright, the blue square sits in the top right; the mask keeps
    // it there, not where the camera wrote it.
    const grey = decode(result.png, "gray");
    expect(grey[50 * 200 + 150]).toBe(255);
    expect(grey[50 * 200 + 50]).toBe(0);
    expect(grey[250 * 200 + 150]).toBe(0);
  });

  it("a soft edge from the segmenter stays soft in the mask", async () => {
    const result = await cutOutPhoto(photoPng(), ramp);
    const grey = decode(result.png, "gray");
    const row = [...grey.slice(100 * 300, 101 * 300)];
    expect(row[0]).toBeLessThan(5);
    expect(row[299]).toBeGreaterThan(250);
    expect(new Set(row).size).toBeGreaterThan(100);
    expect(Math.abs(row[150] - 128)).toBeLessThan(6);
  });

  it("every pixel the mask keeps has the photo's own colour", async () => {
    const photo = image([
      "-seed",
      "7",
      "-size",
      "300x200",
      "plasma:fractal",
      "-fill",
      "#1450C8",
      "-draw",
      "circle 150,100 150,40",
      "png:-",
    ]);
    const before = createHash("sha256").update(photo).digest("hex");
    const result = await cutOutPhoto(photo, ramp);
    // The photo handed in is the photo afterwards.
    expect(createHash("sha256").update(photo).digest("hex")).toBe(before);

    // Composed here only, as the page does it: the photo seen through its
    // mask. Nothing Kiln stores is a composite.
    const dir = mkdtempSync(join(tmpdir(), "kiln-cutout-test-"));
    let composed: Uint8Array;
    try {
      writeFileSync(join(dir, "photo.png"), photo);
      writeFileSync(join(dir, "mask.png"), result.png);
      composed = image([
        join(dir, "photo.png"),
        "(",
        join(dir, "mask.png"),
        "-alpha",
        "off",
        ")",
        "-compose",
        "CopyOpacity",
        "-composite",
        "-depth",
        "8",
        "rgba:-",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const own = decode(photo, "rgb");
    const grey = decode(result.png, "gray");
    expect(composed).toHaveLength(300 * 200 * 4);
    let kept = 0;
    const strangers: number[] = [];
    for (let i = 0; i < 300 * 200; i++) {
      if (grey[i] === 0) continue;
      kept++;
      expect(composed[i * 4 + 3]).toBe(grey[i]);
      for (const c of [0, 1, 2]) {
        if (composed[i * 4 + c] !== own[i * 3 + c]) strangers.push(i);
      }
    }
    expect(kept).toBeGreaterThan(300 * 200 * 0.9);
    expect(strangers).toEqual([]);
  });

  it("a mask made on its own is resized to the size asked for", async () => {
    const half = new Uint8Array(SIDE * SIDE);
    half.fill(255, (SIDE * SIDE) / 2);
    const png = await maskPng(half, 40, 90);
    expect(pngHeader(png)).toMatchObject({
      width: 40,
      height: 90,
      bitDepth: 8,
      colourType: 0,
    });
    const grey = decode(png, "gray");
    expect(grey[10 * 40 + 20]).toBe(0);
    expect(grey[80 * 40 + 20]).toBe(255);
  });

  it("a file that is not a PNG, JPEG or WebP is refused as a photo Kiln cannot open", async () => {
    const svg = new TextEncoder().encode(
      "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>",
    );
    const gif = image(["-size", "20x20", "xc:#C82814", "gif:-"]);
    const noise = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const bytes of [svg, gif, noise]) {
      const segment = vi.fn(keepsBlue.segment);
      const refused = await cutOutPhoto(bytes, { id: "test", segment }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(CutoutFailure);
      expect(refused).toMatchObject({ code: "photo" });
      expect(segment).not.toHaveBeenCalled();
    }
  });

  it("a WebP photo is read like the others", async () => {
    const webp = image([...PHOTO, "rectangle 0,0 99,99", "webp:-"]);
    const result = await cutOutPhoto(webp, keepsBlue);
    expect(pngHeader(result.png)).toMatchObject({ width: 300, height: 200 });
  });

  it("a photo over 8000 px on its longer side is refused the same way", async () => {
    const tooLong = image(["-size", "8001x8", "xc:#C82814", "png:-"]);
    const tooTall = image(["-size", "8x8001", "xc:#C82814", "png:-"]);
    for (const bytes of [tooLong, tooTall]) {
      await expect(cutOutPhoto(bytes, keepsBlue)).rejects.toMatchObject({
        code: "photo",
      });
    }
    const justFits = image(["-size", "8000x8", "xc:#C82814", "png:-"]);
    const result = await cutOutPhoto(justFits, keepsBlue);
    expect(pngHeader(result.png)).toMatchObject({ width: 8000, height: 8 });
  });

  it("the stand-in gives the same mask every time: white at the centre, black in the corners", async () => {
    expect(fakeSegmenter.id).toBe("fake");
    const red = new Uint8Array(SIDE * SIDE * 3).fill(200);
    const dark = new Uint8Array(SIDE * SIDE * 3).fill(3);
    const first = await fakeSegmenter.segment(red);
    const second = await fakeSegmenter.segment(dark);
    expect(first).toHaveLength(SIDE * SIDE);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
    expect(first[(SIDE / 2) * SIDE + SIDE / 2]).toBe(255);
    for (const corner of [0, SIDE - 1, (SIDE - 1) * SIDE, SIDE * SIDE - 1]) {
      expect(first[corner]).toBe(0);
    }
    // Soft at its edge: some pixels are neither kept nor dropped.
    const between = first.filter((v) => v > 0 && v < 255).length;
    expect(between).toBeGreaterThan(0);
    expect(between).toBeLessThan(SIDE * SIDE * 0.2);
  });
});
