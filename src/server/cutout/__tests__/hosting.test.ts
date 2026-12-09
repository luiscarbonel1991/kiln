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

  // The cut-out's own part of the README's System dependencies section,
  // wherever its lines wrap.
  function readmeCutout(): string {
    const readme = read("README.md");
    const from = readme.search(/^## System dependencies/m);
    expect(from).toBeGreaterThan(0);
    const rest = readme.slice(from + 3);
    const section = rest.slice(0, rest.search(/^## /m)).replace(/\s+/g, " ");
    const at = section.search(/\*\*Cut-out\*\*|#{3,4} Cut-out/);
    expect(at).toBeGreaterThanOrEqual(0);
    return section.slice(at);
  }

  it("the README says a cut-out needs about 8 GB, runs in a process of its own and shares one queue between studios", () => {
    const cutout = readmeCutout();
    // Each fact, in whatever words: the memory a cut-out needs while it runs,
    expect(cutout).toMatch(/\b8 ?GB\b/);
    expect(cutout).toMatch(/memory/i);
    // that it runs in a process apart from the server's,
    expect(cutout).toMatch(/process/i);
    expect(cutout).toMatch(/\b(own|separate|apart|child)\b/i);
    // one at a time,
    expect(cutout).toMatch(/\bone\b[^.]*\bat a time\b|\bone by one\b/i);
    // and from one queue for every studio, oldest first.
    expect(cutout).toMatch(/queue/i);
    expect(cutout).toMatch(/\b(shared?|shares|all|every)\b/i);
    expect(cutout).toMatch(/studio/i);
    expect(cutout).toMatch(/oldest/i);
  });

  it("the README names the check command", () => {
    expect(readmeCutout()).toContain("node scripts/cutout-child.mjs --check");
  });

  it("the image check runs the cut-out process's entry, not a bare require", () => {
    const workflow = read(".github/workflows/docker.yml");
    // The step that proves the cut-out works in the image.
    const at = workflow.search(/- name: [^\n]*cut-out/i);
    expect(at).toBeGreaterThan(0);
    const after = workflow.slice(at + 1);
    const next = after.search(/\n\s*(#[^\n]*\n\s*)*- (name|run|uses):/);
    const step = (next < 0 ? after : after.slice(0, next)).replace(/\s+/g, " ");
    expect(step).toContain(
      "docker run --rm kiln:ci node scripts/cutout-child.mjs --check",
    );
    expect(workflow).not.toMatch(/require\(\s*['"]onnxruntime-node['"]\s*\)/);
  });

  it("the workflow runs again when the entry or the child's modules change", () => {
    const workflow = read(".github/workflows/docker.yml");
    // Both lists of paths: a pull request's and a push to main's.
    const lists = workflow.split(/\n\s+paths:\n/).slice(1);
    expect(lists).toHaveLength(2);
    for (const list of lists) {
      const paths = list
        .split("\n")
        .map((line) => /^\s+- (\S+)\s*$/.exec(line)?.[1])
        .slice(
          0,
          list.split("\n").findIndex((line) => !/^\s+- \S+\s*$/.test(line)),
        );
      for (const file of [
        "scripts/cutout-child.mjs",
        "src/server/cutout/birefnet.ts",
        "src/server/cutout/child-main.ts",
      ]) {
        expect(paths, file).toContain(file);
      }
      // What was watched before still is.
      expect(paths).toContain("Dockerfile");
      expect(paths).toContain("scripts/docker-start.sh");
    }
  });

  it("the entry is not kept out of the image", () => {
    const ignored = lines(".dockerignore").filter(
      (line) => line !== "" && !line.startsWith("#"),
    );
    for (const line of ignored) {
      expect(line, line).not.toMatch(
        /^!?\/?(scripts|src)(\/(\*\*?|cutout-child\.mjs|server(\/.*)?))?\/?$/,
      );
      expect(line, line).not.toMatch(/^\/?\*\.(mjs|ts)$/);
    }
    expect(read("Dockerfile")).toMatch(/^COPY \. \.$/m);
  });
});
