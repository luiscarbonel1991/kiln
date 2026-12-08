import { SEGMENTER_IDS } from "@/server/cutout/mode";
import { CutoutFailure, type Segmenter, SIDE } from "@/server/cutout/segmenter";

// BiRefNet lite on this machine's CPU. This is the one module that names the
// runtime (a test enforces it), and it loads it when a cut-out first needs
// it, never when it is imported: a test, a mock run or a machine with no
// binary for it must be able to load everything else.

type Runtime = typeof import("onnxruntime-node");
type Session = Awaited<ReturnType<Runtime["InferenceSession"]["create"]>>;

export type RuntimeLoader = () => Promise<Runtime>;

const AREA = SIDE * SIDE;

// preprocessor_config.json at the pinned revision: pixels scaled to 0–1,
// then (x - mean) / std, the ImageNet numbers.
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

// Pixel by pixel in, channel by channel out: [1, 3, SIDE, SIDE].
export function toInput(rgb: Uint8Array): Float32Array {
  if (rgb.length !== AREA * 3) {
    throw new Error(
      `a picture of ${rgb.length} bytes is not ${SIDE} x ${SIDE}`,
    );
  }
  const input = new Float32Array(AREA * 3);
  for (let channel = 0; channel < 3; channel++) {
    const scale = 1 / (255 * STD[channel]);
    const shift = MEAN[channel] / STD[channel];
    const offset = channel * AREA;
    for (let i = 0; i < AREA; i++) {
      input[offset + i] = rgb[i * 3 + channel] * scale - shift;
    }
  }
  return input;
}

// The model answers a logit a pixel: a sigmoid makes it 0–1, kept as 0–255.
export function toMask(logits: ArrayLike<number>): Uint8Array {
  const mask = new Uint8Array(logits.length);
  for (let i = 0; i < logits.length; i++) {
    mask[i] = Math.round(255 / (1 + Math.exp(-logits[i])));
  }
  return mask;
}

export function birefnetSegmenter(options: {
  modelPath: string;
  load?: RuntimeLoader;
}): Segmenter {
  const load: RuntimeLoader =
    options.load ?? (async () => await import("onnxruntime-node"));
  // One session per process, made by the first cut-out and shared by those
  // that start with it.
  let ready: Promise<{ ort: Runtime; session: Session }> | null = null;

  const open = () => {
    ready ??= (async () => {
      try {
        const ort = await load();
        const session = await ort.InferenceSession.create(options.modelPath);
        return { ort, session };
      } catch (error) {
        // A failed start is not kept: the next cut-out tries again.
        ready = null;
        throw new CutoutFailure("runtime", { cause: error });
      }
    })();
    return ready;
  };

  return {
    id: SEGMENTER_IDS.local,
    segment: async (rgb) => {
      const input = toInput(rgb);
      const { ort, session } = await open();
      const results = await session.run({
        [session.inputNames[0]]: new ort.Tensor("float32", input, [
          1,
          3,
          SIDE,
          SIDE,
        ]),
      });
      const logits = results[session.outputNames[0]]?.data;
      if (!(logits instanceof Float32Array) || logits.length !== AREA) {
        throw new Error(
          "the cut-out model answered something else than a mask",
        );
      }
      return toMask(logits);
    },
  };
}
