import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

// The cut-out model's file on this machine: fetched once from one pinned
// address, checked by size and sha256, and kept under its own name.
//
// `pnpm cutout:model` (scripts/cutout-model.mjs) loads this file as it is,
// through Node's own type stripping. So it imports only node: modules and
// uses only syntax Node can erase (no enum, no parameter property, no path
// alias); a test holds it to that. Its failures are therefore plain errors
// with a `code`; where the segmenter is picked they become CutoutFailure.
//
// The folder is whatever KILN_MODELS_DIR says, so the build cannot know it:
// each path made from it tells the bundler not to trace it.

const REPOSITORY = "onnx-community/BiRefNet_lite-ONNX";
const REVISION = "de15b22ba131738a16dff04aab8bdf8dc32e3ac1";
const FILE = "onnx/model.onnx";

export const MODEL = {
  repository: REPOSITORY,
  revision: REVISION,
  file: FILE,
  url: `https://huggingface.co/${REPOSITORY}/resolve/${REVISION}/${FILE}`,
  bytes: 224_005_088,
  sha256: "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333",
  name: "birefnet-lite-de15b22.onnx",
};

export type ModelFile = typeof MODEL;

export type ModelFailureCode = "model-unreachable" | "model-mismatch";

export interface ModelDeps {
  fetch?: typeof fetch;
  model?: ModelFile;
  // How long the whole fetch may take.
  timeoutMs?: number;
}

const FETCH_LIMIT_MS = 15 * 60_000;

function failure(
  code: ModelFailureCode,
  message: string,
  cause?: unknown,
): Error & { code: ModelFailureCode } {
  return Object.assign(new Error(message, { cause }), { code });
}

export function modelFailureCode(error: unknown): ModelFailureCode | null {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "model-unreachable" || code === "model-mismatch"
    ? code
    : null;
}

export function modelsDir(value: string | undefined): string {
  return value || join(process.cwd(), ".kiln", "models");
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    const found = await stat(path);
    return found.isFile() ? found.size : null;
  } catch {
    return null;
  }
}

// Whether the file is there at the pinned size. No hashing: this is for a
// page, to say whether the first cut-out will fetch; ensureModel is the
// check that counts.
export async function modelPresent(
  dir: string,
  model: ModelFile = MODEL,
): Promise<boolean> {
  return (
    (await sizeOf(join(/* turbopackIgnore: true */ dir, model.name))) ===
    model.bytes
  );
}

async function hashOf(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// Fetched to a temporary name in the same folder, hashed while it is
// written, and renamed only when size and hash are the pinned ones; the
// temporary file never outlives the call.
async function fetchModel(
  dir: string,
  model: ModelFile,
  deps: ModelDeps,
): Promise<string> {
  const path = join(/* turbopackIgnore: true */ dir, model.name);
  const temp = join(
    /* turbopackIgnore: true */ dir,
    `.${model.name}.${randomUUID()}.part`,
  );
  const limit = new AbortController();
  const timer = setTimeout(
    () => limit.abort(),
    deps.timeoutMs ?? FETCH_LIMIT_MS,
  );
  const unreachable = (why: string, cause?: unknown) =>
    failure(
      "model-unreachable",
      `could not fetch the cut-out model from ${model.url}: ${why}`,
      cause,
    );
  try {
    await mkdir(dir, { recursive: true });
    let response: Response;
    try {
      response = await (deps.fetch ?? fetch)(model.url, {
        signal: limit.signal,
        redirect: "follow",
      });
    } catch (error) {
      throw unreachable(
        limit.signal.aborted ? "it took too long" : "no answer",
        error,
      );
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw unreachable(`it answered ${response.status}`);
    }

    const hash = createHash("sha256");
    let written = 0;
    const out = await open(temp, "wx");
    try {
      const reader = response.body.getReader();
      while (true) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (error) {
          throw unreachable(
            limit.signal.aborted
              ? "it took too long"
              : "the connection dropped",
            error,
          );
        }
        if (chunk.done) break;
        written += chunk.value.byteLength;
        // More than the pinned size is already not the file: stop there.
        if (written > model.bytes) {
          await reader.cancel().catch(() => {});
          break;
        }
        hash.update(chunk.value);
        await out.write(chunk.value);
      }
    } finally {
      await out.close();
    }

    if (written !== model.bytes || hash.digest("hex") !== model.sha256) {
      throw failure(
        "model-mismatch",
        `the file fetched from ${model.url} was not the expected file (size or sha256), so it was deleted`,
      );
    }
    await rename(temp, path);
    return path;
  } finally {
    clearTimeout(timer);
    await rm(temp, { force: true });
  }
}

async function checkedOrFetched(
  dir: string,
  model: ModelFile,
  deps: ModelDeps,
): Promise<string> {
  const path = join(/* turbopackIgnore: true */ dir, model.name);
  if (
    (await sizeOf(path)) === model.bytes &&
    (await hashOf(path)) === model.sha256
  ) {
    return path;
  }
  return fetchModel(dir, model, deps);
}

// One promise per file in this process: callers that start together share
// one check and one fetch, and a file that passed is not hashed again. A
// failure is forgotten, so the next call tries again.
const ensured = new Map<string, Promise<string>>();

// The model's path, with the file there and checked. Rejects with a `code`:
// "model-unreachable" or "model-mismatch".
export function ensureModel(
  dir: string,
  deps: ModelDeps = {},
): Promise<string> {
  const model = deps.model ?? MODEL;
  const path = join(/* turbopackIgnore: true */ dir, model.name);
  const running = ensured.get(path);
  if (running) return running;
  const started = checkedOrFetched(dir, model, deps);
  ensured.set(path, started);
  started.catch(() => {
    if (ensured.get(path) === started) ensured.delete(path);
  });
  return started;
}

export interface ModelCommandDeps extends ModelDeps {
  print?: (line: string) => void;
}

// `pnpm cutout:model`: the same check and fetch as the first cut-out's, for
// a host that has a network now and will not later. Returns the exit code.
export async function runModelCommand(
  dir: string,
  deps: ModelCommandDeps = {},
): Promise<number> {
  const model = deps.model ?? MODEL;
  const print = deps.print ?? ((line: string) => console.log(line));
  const size = `${model.bytes.toLocaleString("en-US")} bytes`;
  if (!(await modelPresent(dir, model))) {
    print(`Fetching Kiln's cut-out model (${size}) from ${model.url}`);
  }
  try {
    const path = await ensureModel(dir, deps);
    print(`Kiln's cut-out model is in place: ${size} at ${path}`);
    return 0;
  } catch (error) {
    const code = modelFailureCode(error);
    if (code === "model-mismatch") {
      print(
        "The file Kiln fetched was not the expected file, so it was deleted. Try again.",
      );
    } else if (code === "model-unreachable") {
      print(
        "Kiln could not fetch its cut-out model. Run this where there is a network, or copy the file into the folder below.",
      );
    } else {
      print("Kiln could not keep its cut-out model on this disk.");
    }
    print(error instanceof Error ? error.message : String(error));
    print(`Folder: ${dir}`);
    return 1;
  }
}
