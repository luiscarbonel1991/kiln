#!/usr/bin/env node
// Fetch and check Kiln's cut-out model ahead of the first cut-out
// (pnpm cutout:model), for a host that will have no network later. It runs
// the worker's own code: Node loads the TypeScript module as it is.
import "dotenv/config";

const { modelsDir, runModelCommand } = await import(
  new URL("../src/server/cutout/model-file.ts", import.meta.url).href
);

process.exit(await runModelCommand(modelsDir(process.env.KILN_MODELS_DIR)));
