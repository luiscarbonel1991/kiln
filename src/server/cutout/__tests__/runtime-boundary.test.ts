import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The runtime that runs the cut-out model is a native package of about
// 300 MB: installed at one exact version, never built or completed by its own
// install script (on linux/x64 that script downloads GPU files), and named by
// one module only, so nothing else can load it.
const root = process.cwd();
const RUNTIME = "onnxruntime-node";
const HOME = "src/server/cutout/birefnet.ts";

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  pnpm?: Record<string, unknown>;
};

// The items of a top-level list of pnpm-workspace.yaml ("key:" then "  - x").
function workspaceList(key: string): string[] {
  const lines = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8").split(
    "\n",
  );
  const start = lines.findIndex((line) => line.trim() === `${key}:`);
  if (start < 0) return [];
  const items: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^\s+-\s+["']?([^"'#\s]+)["']?/.exec(line);
    if (item) items.push(item[1]);
    else if (line.trim() !== "" && !line.trim().startsWith("#")) break;
  }
  return items;
}

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return ["__tests__", "node_modules", "dist", ".next"].includes(name)
        ? []
        : sources(path);
    }
    return /\.(ts|tsx|mts|mjs|js|cjs)$/.test(name) ? [path] : [];
  });
}

describe("the cut-out's runtime", () => {
  it("onnxruntime-node is in the dependencies at an exact version", () => {
    expect(pkg.dependencies?.[RUNTIME]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.devDependencies?.[RUNTIME]).toBeUndefined();
    expect(pkg.optionalDependencies?.[RUNTIME]).toBeUndefined();
    // In the app only: the engine and the CLI stay small.
    for (const name of readdirSync(join(root, "packages"))) {
      const path = join(root, "packages", name, "package.json");
      if (!existsSync(path)) continue;
      expect(readFileSync(path, "utf8")).not.toContain(RUNTIME);
    }
  });

  it("its install script is skipped: it is in ignoredBuiltDependencies and in no allow list", () => {
    expect(workspaceList("ignoredBuiltDependencies")).toContain(RUNTIME);
    expect(workspaceList("onlyBuiltDependencies")).not.toContain(RUNTIME);
    expect(workspaceList("neverBuiltDependencies")).not.toContain(RUNTIME);
    expect(JSON.stringify(pkg.pnpm ?? {})).not.toContain(RUNTIME);
  });

  it("nothing but the BiRefNet module names onnxruntime-node", () => {
    const files = [
      ...sources(join(root, "src")),
      ...sources(join(root, "packages")),
      ...sources(join(root, "scripts")),
    ];
    expect(files.length).toBeGreaterThan(100);
    const naming = files
      .filter((path) => readFileSync(path, "utf8").includes(RUNTIME))
      .map((path) => relative(root, path));
    expect(naming.filter((path) => path !== HOME)).toEqual([]);
  });
});
