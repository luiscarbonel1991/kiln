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
// The cut-out process's entry: the one file that loads the model's code.
// The server starts it as a process, by its path, and never imports it.
const ENTRY = "scripts/cutout-child.mjs";
const RUNNER = "src/server/cutout/child-runner.ts";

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

// What a file imports, static or dynamic, types or not.
function imports(path: string): string[] {
  const source = readFileSync(path, "utf8");
  return [
    ...source.matchAll(/\bfrom\s+["']([^"']+)["']/g),
    ...source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g),
    ...source.matchAll(/^\s*import\s+["']([^"']+)["']/gm),
    ...source.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g),
  ].map((match) => match[1]);
}

const everySource = () => [
  ...sources(join(root, "src")),
  ...sources(join(root, "packages")),
  ...sources(join(root, "scripts")),
];

// Comments say what the code does not do; only the code is read.
const code = (path: string) =>
  readFileSync(path, "utf8")
    .replace(/\/\*(?!\s*turbopackIgnore)[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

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

  it("only the cut-out process's entry imports the BiRefNet module", () => {
    expect(existsSync(join(root, ENTRY))).toBe(true);
    const naming = everySource()
      .filter((path) => relative(root, path) !== HOME)
      .filter((path) => /cutout\/birefnet|\.\/birefnet/.test(code(path)))
      .map((path) => relative(root, path));
    expect(naming).toEqual([ENTRY]);
  });

  it("the server reaches the entry by a path the bundler is told to ignore, never by an import", () => {
    expect(existsSync(join(root, RUNNER))).toBe(true);
    const runner = code(join(root, RUNNER));
    // One constant: the app's root, then the entry's name.
    expect(runner).toMatch(
      /join\(\s*\/\*\s*turbopackIgnore:\s*true\s*\*\/\s*process\.cwd\(\),\s*["']scripts["'],\s*["']cutout-child\.mjs["']/,
    );
    // Nothing the bundler follows, rewrites or copies names it.
    for (const path of everySource()) {
      const source = code(path);
      if (!source.includes("cutout-child")) continue;
      expect(source, relative(root, path)).not.toMatch(
        /(import\s*\(|require(\.resolve)?\s*\(|new URL\s*\()[^)]*cutout-child/,
      );
      expect(
        imports(path).filter((name) => name.includes("cutout-child")),
        relative(root, path),
      ).toEqual([]);
    }
    // And only the runner names it at all, in what the server loads (the
    // child's own side may say its name, in a line for whoever starts it).
    const naming = sources(join(root, "src"))
      .filter((path) => code(path).includes("cutout-child"))
      .map((path) => relative(root, path))
      .filter((path) => path !== "src/server/cutout/child-main.ts");
    expect(naming).toEqual([RUNNER]);
  });

  it("the BiRefNet module imports nothing of Kiln's", () => {
    const others = imports(join(root, HOME)).filter(
      (name) => !name.startsWith("node:") && name !== RUNTIME,
    );
    expect(others).toEqual([]);
  });

  it("the loop, the runner and the module that picks the segmenter reach neither the runtime nor the BiRefNet module", () => {
    // Every file the loop loads, by following the app's own imports.
    const seen = new Set<string>();
    const walk = (path: string) => {
      if (seen.has(path) || !existsSync(path)) return;
      seen.add(path);
      for (const name of imports(path)) {
        const base = name.startsWith("@/server/")
          ? join(root, "src", name.slice(2))
          : name.startsWith(".")
            ? join(path, "..", name)
            : null;
        if (!base) continue;
        walk(/\.(ts|tsx|mjs)$/.test(base) ? base : `${base}.ts`);
      }
    };
    walk(join(root, "src/server/cutout-worker.ts"));
    walk(join(root, "src/server/cutout/pick.ts"));
    const reached = [...seen].map((path) => relative(root, path));
    expect(reached).toContain("src/server/cutout/pick.ts");
    // The loop's segmenter is the runner's: the process, not the model.
    expect(reached).toContain(RUNNER);
    expect(reached).not.toContain(HOME);
    for (const path of reached) {
      expect(readFileSync(join(root, path), "utf8"), path).not.toContain(
        RUNTIME,
      );
    }
  });
});
