import {
  type CutoutRunner,
  childSegmenter,
  cutoutRunner,
} from "@/server/cutout/child-runner";
import { fakeSegmenter } from "@/server/cutout/fake";
import { type CutoutMode, SEGMENTER_IDS } from "@/server/cutout/mode";
import { ensureModel, modelFailureCode } from "@/server/cutout/model-file";
import { CutoutFailure, type Segmenter } from "@/server/cutout/segmenter";

export interface PickDeps {
  ensureModel?: (dir: string) => Promise<string>;
  // What starts the cut-out process; this server's own by default.
  runner?: CutoutRunner;
}

// The segmenter of a mode: the stand-in, none when cut-outs are off, or the
// local model once its file is in place. Only "local" touches the disk or
// the network, and the model itself runs in the cut-out process: picking
// starts nothing, and nothing is kept between picks.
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
  return childSegmenter({
    id: SEGMENTER_IDS.local,
    modelPath,
    runner: deps.runner ?? cutoutRunner(),
  });
}
