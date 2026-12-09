import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The thread that watches the parent's end of the line while the model
// holds the main thread (what it does is in child-blocked.test.ts). Here:
// it is a file of its own, type-checked or linted like any other, the image
// check runs again when it changes, and only the line's end makes it kill.
const root = process.cwd();
const read = (name: string) => readFileSync(join(root, name), "utf8");

function filesUnder(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (name === "__tests__" || name === "node_modules") return [];
    return statSync(join(root, path)).isDirectory() ? filesUnder(path) : [path];
  });
}

// Comments say what the code does not do; only the code is read.
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const SOURCES = [...filesUnder("src/server/cutout"), ...filesUnder("scripts")]
  .filter((path) => /\.(ts|mts|mjs|js|cjs)$/.test(path))
  .sort();

// The files that kill their own process from a worker thread.
const watchers = () =>
  SOURCES.filter((path) => {
    const source = code(path);
    return (
      /worker_threads/.test(source) &&
      /workerData/.test(source) &&
      /process\.kill\(\s*process\.pid/.test(source)
    );
  });

describe("the thread that watches the parent's end of the line", () => {
  it("no thread of the cut-out's runs from a string of source", () => {
    for (const path of SOURCES) {
      expect(code(path), path).not.toMatch(/\beval\s*:\s*true\b/);
    }
  });

  it("it is one file of its own, and no module that does anything else", () => {
    const found = watchers();
    expect(found).toHaveLength(1);
    const [watcher] = found;
    expect(watcher).not.toBe("src/server/cutout/child-main.ts");
    expect(watcher).not.toBe("scripts/cutout-child.mjs");
    // Whoever starts it names the file, not its text.
    const name = watcher.split("/").at(-1) ?? "";
    const starters = SOURCES.filter(
      (path) => path !== watcher && /new Worker\(/.test(code(path)),
    );
    expect(starters.length).toBeGreaterThan(0);
    expect(starters.some((path) => code(path).includes(name))).toBe(true);
  });

  it("the image check runs again when the watcher changes", () => {
    const [watcher] = watchers();
    expect(watcher).toBeDefined();
    expect(watcher).not.toBe("src/server/cutout/child-main.ts");
    const lists = read(".github/workflows/docker.yml")
      .split(/\n\s+paths:\n/)
      .slice(1);
    expect(lists).toHaveLength(2);
    for (const list of lists) {
      const rows = list.split("\n");
      const end = rows.findIndex((line) => !/^\s+- \S+\s*$/.test(line));
      const paths = rows
        .slice(0, end < 0 ? rows.length : end)
        .map((line) => line.trim().slice(2));
      expect(paths).toContain(watcher);
    }
  });

  it("only the line's end or close makes it kill: an error of its own leaves a healthy cut-out alone", () => {
    const [watcher] = watchers();
    expect(watcher).toBeDefined();
    const source = code(watcher ?? "src/server/cutout/child-main.ts");
    const handlerOf = (event: string) =>
      [
        ...source.matchAll(
          new RegExp(
            `\\.(?:on|once)\\(\\s*["']${event}["']\\s*,\\s*([^\\n]+)`,
            "g",
          ),
        ),
      ].map((found) => found[1].replace(/\)?;?\s*$/, ""));
    const kills = new Set([...handlerOf("end"), ...handlerOf("close")]);
    expect(kills.size).toBeGreaterThan(0);
    for (const onError of handlerOf("error")) {
      expect(kills.has(onError), onError).toBe(false);
      expect(onError).not.toMatch(/kill|exit/);
    }
  });
});
