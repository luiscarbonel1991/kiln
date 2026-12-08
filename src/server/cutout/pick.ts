import {
  birefnetSegmenter,
  type RuntimeLoader,
} from "@/server/cutout/birefnet";
import { fakeSegmenter } from "@/server/cutout/fake";
import type { CutoutMode } from "@/server/cutout/mode";
import { ensureModel, modelFailureCode } from "@/server/cutout/model-file";
import { CutoutFailure, type Segmenter } from "@/server/cutout/segmenter";

export interface PickDeps {
  ensureModel?: (dir: string) => Promise<string>;
  load?: RuntimeLoader;
}

// One local segmenter, and so one session, per model file in this process.
const local = new Map<string, Segmenter>();

// The segmenter of a mode: the stand-in, none when cut-outs are off, or the
// local model once its file is in place. Only "local" touches the disk, the
// network or the runtime.
export async function pickSegmenter(
  mode: CutoutMode,
  dir: string,
  deps: PickDeps = {},
): Promise<Segmenter | null> {
  if (mode === "off") return null;
  if (mode === "fake") return fakeSegmenter;
  let modelPath: string;
  try {
    modelPath = await (deps.ensureModel ?? ensureModel)(dir);
  } catch (error) {
    // The model file's module can only reject with a plain { code } (it is
    // loaded unbuilt by a script); here it becomes the failure a row keeps.
    const code = modelFailureCode(error);
    if (code) throw new CutoutFailure(code, { cause: error });
    throw error;
  }
  let segmenter = local.get(modelPath);
  if (!segmenter) {
    segmenter = birefnetSegmenter({ modelPath, load: deps.load });
    local.set(modelPath, segmenter);
  }
  return segmenter;
}
