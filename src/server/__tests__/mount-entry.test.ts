import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Two paths write a mounted take: the board's action, for a person, and
// Kiln's own loop, for a setting that asked for it. The HTTP API, MCP, the
// chat's tools, the queue's worker and the CLI have no mount; they read a
// mounted take as any take. A source scan, as boundaries.test.ts scans.
const repo = join(import.meta.dirname, "..", "..", "..");
const SKIP = new Set(["__tests__", "__fixtures__", "node_modules", "dist"]);

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return SKIP.has(name) ? [] : sources(path);
    }
    return /\.tsx?$/.test(path) ? [path] : [];
  });
}

const ACTION = join("src", "app", "actions", "frame-mount.ts");
const REPOSITORY = join("src", "server", "mount-repository.ts");
const LOOP = join("src", "server", "mount-worker.ts");

// Every source file that names a function.
const naming = (name: RegExp) =>
  [...sources(join(repo, "src")), ...sources(join(repo, "packages"))]
    .filter((path) => name.test(readFileSync(path, "utf8")))
    .map((path) => relative(repo, path))
    .sort();

describe("who can mount", () => {
  it("only the board's action and the repository name mountProduct", () => {
    expect(naming(/\bmountProduct\b/)).toEqual([ACTION, REPOSITORY].sort());
  });

  it("only Kiln's own loop and the repository name the mount of a setting that waits", () => {
    expect(naming(/\bmountWaitingSetting\b/)).toEqual(
      [LOOP, REPOSITORY].sort(),
    );
  });

  it("the action is a maker action from the guarded shapes", () => {
    const source = readFileSync(join(repo, ACTION), "utf8");
    expect(source).toMatch(/export const mountProductAction = makerAction\(/);
    expect(source).toMatch(/from "@\/server\/mount-repository"/);
  });

  it("the HTTP API, MCP, the chat's tools, the worker and the CLI import nothing of the mount", () => {
    const surfaces = [
      join("src", "app", "api"),
      join("src", "server", "mcp"),
      join("src", "server", "tools"),
      join("src", "server", "agent"),
      join("src", "worker"),
      join("packages", "cli"),
    ];
    const files = surfaces.flatMap((dir) => sources(join(repo, dir)));
    expect(files.length).toBeGreaterThan(20);
    const reaching = files
      .filter((path) =>
        /mount-repository|actions\/frame-mount|server\/mount\//.test(
          readFileSync(path, "utf8"),
        ),
      )
      .map((path) => relative(repo, path));
    expect(reaching).toEqual([]);
  });
});
