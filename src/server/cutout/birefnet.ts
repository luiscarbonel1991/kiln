// BiRefNet lite on this machine's CPU, for the cut-out process and nothing
// else: one cut-out holds about 8 GB while it runs, so the server never
// loads this module (a test enforces it) and the process that does ends
// after its cut-out. It is the one module that names the runtime, and it
// loads it when a cut-out needs it, never when it is imported.
//
// Node loads this file as it is, from the process's entry script: it
// imports nothing of Kiln's, and its failures are plain errors with a code.

type Runtime = typeof import("onnxruntime-node");

export type RuntimeLoader = () => Promise<Runtime>;

// The segmenter's side (segmenter.ts), said again here: this file may not
// import it. A test holds the two together.
export const SIDE = 1024;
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

export async function loadRuntime(): Promise<Runtime> {
  const loaded: Runtime & { default?: Runtime } = await import(
    "onnxruntime-node"
  );
  // A CommonJS package: under plain Node its exports are the default.
  return loaded.default ?? loaded;
}

type FailureCode = "runtime" | "memory";

function failure(code: FailureCode, cause: unknown): Error {
  return Object.assign(new Error(`the cut-out model: ${code}`, { cause }), {
    code,
  });
}

// How the runtime (1.31.1) and the C++ library under it say that memory
// could not be had: "Failed to allocate memory for requested buffer of size
// N", "BFC Arena ran out of memory trying to allocate N", "Memory
// allocation failed. Size=N", "std::bad_alloc".
const ALLOCATION =
  /failed to allocate memory|ran out of memory|memory allocation failed|bad_alloc/i;

const outOfMemory = (error: unknown) =>
  ALLOCATION.test(error instanceof Error ? error.message : String(error));

// One cut-out: one session, one run, nothing kept. `load` is how the
// runtime is had (loadRuntime, for the process's entry); `loaded` is called
// once the model is ready to run. A runtime or a model that will not load is
// "runtime", an allocation the runtime reports is "memory"; anything else
// is passed on as it is.
export async function segmentOnce(
  modelPath: string,
  rgb: Uint8Array,
  load: RuntimeLoader = loadRuntime,
  loaded: () => void = () => {},
): Promise<Uint8Array> {
  const input = toInput(rgb);
  let ort: Runtime;
  let session: Awaited<ReturnType<Runtime["InferenceSession"]["create"]>>;
  try {
    ort = await load();
    session = await ort.InferenceSession.create(modelPath);
  } catch (error) {
    throw failure(outOfMemory(error) ? "memory" : "runtime", error);
  }
  loaded();
  let results: Awaited<ReturnType<typeof session.run>>;
  try {
    results = await session.run({
      [session.inputNames[0]]: new ort.Tensor("float32", input, [
        1,
        3,
        SIDE,
        SIDE,
      ]),
    });
  } catch (error) {
    if (outOfMemory(error)) throw failure("memory", error);
    throw error;
  }
  const logits = results[session.outputNames[0]]?.data;
  if (!(logits instanceof Float32Array) || logits.length !== AREA) {
    throw new Error("the cut-out model answered something else than a mask");
  }
  return toMask(logits);
}
