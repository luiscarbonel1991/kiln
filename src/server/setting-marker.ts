import {
  findMarker,
  type MarkerFinding,
  MarkerTimeout,
} from "@/domain/marker-pixels";
import {
  type MarkerAsk,
  markerRecord,
  type SceneMarker,
  uncheckedMarker,
} from "@/domain/scene-marker";
import { decodeImage, imageSize } from "@/server/qc/decode";
import { greyPng } from "@/server/qc/grey-png";

// A setting's marker, measured in the server's own process for free: the
// stored image decoded as the take check decodes it, the marker found by its
// colour, its mask written as a grey PNG and stored. It never throws and
// never costs the setting (it was paid for): a format it cannot open, a
// finder that throws or runs out of time, or a mask that cannot be stored
// lands it unchecked, with why.

// As the take check's.
export const MARK_TIMEOUT_MS = 20_000;
// A 2K setting is measured at its own size.
export const SETTING_DECODE_MAX = 4096;
const STORE_ATTEMPTS = 3;

type Point = [number, number];
type Found = NonNullable<MarkerFinding["found"]>;

// A finding on a smaller decode, in the setting's own pixels: each decoded
// pixel covers sx x sy of them; the mask is scaled up nearest-neighbour.
function scaledBack(
  finding: MarkerFinding,
  from: { width: number; height: number },
  to: { width: number; height: number },
): MarkerFinding {
  const { found, mask } = finding;
  if (!found || !mask) return finding;
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  const left = (x: number) => Math.round(x * sx);
  const top = (y: number) => Math.round(y * sy);
  const right = (x: number) => Math.round((x + 1) * sx) - 1;
  const bottom = (y: number) => Math.round((y + 1) * sy) - 1;
  const { box, corners } = found;
  const x0 = left(box.x);
  const y0 = top(box.y);
  const scaled: Found = {
    box: {
      x: x0,
      y: y0,
      w: right(box.x + box.w - 1) - x0 + 1,
      h: bottom(box.y + box.h - 1) - y0 + 1,
    },
    corners: {
      tl: [left(corners.tl[0]), top(corners.tl[1])] as Point,
      tr: [right(corners.tr[0]), top(corners.tr[1])] as Point,
      br: [right(corners.br[0]), bottom(corners.br[1])] as Point,
      bl: [left(corners.bl[0]), bottom(corners.bl[1])] as Point,
    },
    areaPx: Math.round(found.areaPx * sx * sy),
    fill: found.fill,
  };
  const out = new Uint8Array(to.width * to.height);
  const column = new Int32Array(to.width);
  for (let X = 0; X < to.width; X++) {
    column[X] = Math.min(from.width - 1, Math.floor(X / sx));
  }
  for (let Y = 0; Y < to.height; Y++) {
    const row = Math.min(from.height - 1, Math.floor(Y / sy)) * from.width;
    for (let X = 0; X < to.width; X++)
      out[Y * to.width + X] = mask[row + column[X]];
  }
  return { ...finding, found: scaled, mask: out };
}

async function storeMask(
  store: (bytes: Uint8Array, mime: string, prefix: string) => Promise<string>,
  bytes: Uint8Array,
): Promise<string | null> {
  for (let i = 0; i < STORE_ATTEMPTS; i++) {
    try {
      return await store(bytes, "image/png", "masks");
    } catch {}
  }
  return null;
}

export async function markSetting(
  asked: MarkerAsk,
  image: { bytes: Uint8Array; mime: string },
  deps: {
    storeAsset(
      bytes: Uint8Array,
      mime: string,
      prefix: string,
    ): Promise<string>;
    now?: () => number;
    timeoutMs?: number;
    maxSide?: number;
  },
): Promise<SceneMarker> {
  const at = () => new Date().toISOString();
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? MARK_TIMEOUT_MS;
  const size = imageSize(image.bytes);
  if (!size || size.width === 0 || size.height === 0) {
    return uncheckedMarker(asked, { width: 0, height: 0 }, "decode", at());
  }
  // The deadline bounds the synchronous pass (it cannot be raced from
  // outside); the race bounds the awaits.
  const deadline = now() + timeoutMs;
  const run = async (): Promise<SceneMarker> => {
    const img = decodeImage(
      image.bytes,
      image.mime,
      deps.maxSide ?? SETTING_DECODE_MAX,
    );
    if (!img) return uncheckedMarker(asked, size, "decode", at());
    let finding: MarkerFinding;
    try {
      finding = findMarker(img, { deadline, now });
    } catch (error) {
      return uncheckedMarker(
        asked,
        size,
        error instanceof MarkerTimeout ? "timeout" : "error",
        at(),
      );
    }
    if (img.width !== size.width || img.height !== size.height) {
      finding = scaledBack(finding, img, size);
    }
    if (finding.status !== "found" || !finding.mask) {
      return markerRecord(asked, size, finding, null, at());
    }
    const maskUrl = await storeMask(
      deps.storeAsset,
      greyPng(finding.mask, size.width, size.height),
    );
    return markerRecord(asked, size, finding, maskUrl, at());
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(),
      new Promise<SceneMarker>((resolve) => {
        timer = setTimeout(
          () => resolve(uncheckedMarker(asked, size, "timeout", at())),
          timeoutMs,
        );
      }),
    ]);
  } catch {
    return uncheckedMarker(asked, size, "error", at());
  } finally {
    clearTimeout(timer);
  }
}
