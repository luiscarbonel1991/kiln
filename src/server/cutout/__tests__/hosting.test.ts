import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Where the cut-out model lives on a host: in a volume of its own, outside
// the image and outside git; and what the README tells whoever runs Kiln.
const root = process.cwd();
const read = (name: string) => readFileSync(join(root, name), "utf8");
const lines = (name: string) =>
  read(name)
    .split("\n")
    .map((line) => line.trim());

describe("hosting the cut-out model", () => {
  it("the compose file keeps the model in a kiln-models volume at /app/.kiln/models", () => {
    const compose = read("docker-compose.yml");
    expect(lines("docker-compose.yml")).toContain(
      "- kiln-models:/app/.kiln/models",
    );
    // Declared and named like its neighbours.
    expect(compose).toMatch(/^ {2}kiln-models:\n {4}name: kiln-models$/m);
    // The secret key's volume is still its own.
    expect(lines("docker-compose.yml")).toContain("- kiln-secrets:/app/.kiln");
  });

  it(".kiln is ignored by git and by the image", () => {
    expect(lines(".gitignore")).toContain("/.kiln/");
    expect(
      lines(".dockerignore").some((line) => /^\/?\.kiln\/?$/.test(line)),
    ).toBe(true);
  });

  it("the Dockerfile never fetches or copies the model", () => {
    const dockerfile = read("Dockerfile");
    expect(dockerfile).not.toMatch(
      /huggingface|\.onnx|birefnet|cutout:model|cutout-model|\.kiln\/models/i,
    );
  });

  it("the README names the runtime, the model's source and licence, the folder, the command and the switch", async () => {
    const { MODEL } = await import("@/server/cutout/model-file");
    const readme = read("README.md");
    // The System dependencies section, up to the next one.
    const from = readme.search(/^## System dependencies/m);
    expect(from).toBeGreaterThan(0);
    const rest = readme.slice(from + 3);
    const section = rest.slice(0, rest.search(/^## /m));
    expect(section).toMatch(/\*\*Cut-out\*\*|^#{3,4} Cut-out/m);
    // Lines wrap where they like.
    const flat = section.replace(/\s+/g, " ");
    for (const said of [
      "onnxruntime-node",
      "300 MB",
      "Intel Mac",
      MODEL.repository,
      MODEL.revision.slice(0, 7),
      "MIT",
      "224 MB",
      "KILN_MODELS_DIR",
      "kiln-models",
      "pnpm cutout:model",
      "docker compose exec app pnpm cutout:model",
      "KILN_CUTOUT",
      "CORS",
    ]) {
      expect(flat, said).toContain(said);
    }
    // The time per photo is the one measured in the hand run, with its day.
    expect(flat).toMatch(/\d+(\.\d+)?\s*(s|seconds?)\b[^.]*\bphoto/i);
    expect(flat).toMatch(/20\d\d-\d\d-\d\d/);
    // The link to the section near the top still lands on its heading.
    const anchor = /\[System dependencies\]\(#([^)]+)\)/.exec(readme)?.[1];
    const title = /^## (System dependencies.*)$/m.exec(readme)?.[1] ?? "";
    expect(title.toLowerCase()).toContain("cut-out");
    expect(anchor).toBe(
      title
        .toLowerCase()
        .replace(/[^a-z0-9 -]/g, "")
        .replace(/ /g, "-"),
    );
  });
});
