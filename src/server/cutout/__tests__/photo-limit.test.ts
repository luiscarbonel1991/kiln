import { beforeEach, describe, expect, it, vi } from "vitest";
import { flatPhoto } from "@/server/cutout/__tests__/stand-ins/harness";

// Every ImageMagick a cut-out starts is watched: a photo that makes the
// decoder spin must not hold the one slot every studio shares, so each run
// has its own limit, well inside the loop's two minutes, and a signal that
// ends it. The real ImageMagick runs; only how it is started is recorded.
const LOOP_LIMIT_MS = 120_000;

const started = vi.hoisted(
  () => [] as { command: string; options: Record<string, unknown> }[],
);

vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const { promisify: promisified } = await import("node:util");
  const note = (command: unknown, rest: unknown[]) => {
    const options = rest.find(
      (one) => typeof one === "object" && one !== null && !Array.isArray(one),
    );
    started.push({
      command: String(command),
      options: (options ?? {}) as Record<string, unknown>,
    });
  };
  const watched = <F extends (...args: never[]) => unknown>(run: F): F => {
    const through = ((...args: unknown[]) => {
      note(args[0], args.slice(1));
      return (run as unknown as (...all: unknown[]) => unknown)(...args);
    }) as unknown as F;
    const custom = (run as { [promisified.custom]?: unknown })[
      promisified.custom
    ];
    if (typeof custom === "function") {
      Object.defineProperty(through, promisified.custom, {
        value: (...args: unknown[]) => {
          note(args[0], args.slice(1));
          return custom(...args);
        },
      });
    }
    return through;
  };
  return {
    ...real,
    execFile: watched(real.execFile),
    spawn: watched(real.spawn),
  };
});

const { maskPng, readPhoto } = await import("@/server/cutout/photo");

const SIDE = 1024;
const magicks = () =>
  started.filter((one) => /(^|\/)(magick|convert|identify)$/.test(one.command));

describe("ImageMagick, as a cut-out starts it", () => {
  beforeEach(() => {
    started.length = 0;
  });

  it("reading a photo: every run has a time limit inside the loop's own, and a signal that ends it", async () => {
    const photo = await readPhoto(flatPhoto("120x80", "#C82814"));
    expect(photo).toMatchObject({ width: 120, height: 80 });

    const runs = magicks();
    expect(runs.length).toBeGreaterThan(0);
    for (const { options } of runs) {
      expect(options.timeout).toEqual(expect.any(Number));
      expect(options.timeout as number).toBeGreaterThan(0);
      expect(options.timeout as number).toBeLessThan(LOOP_LIMIT_MS);
      expect(options.killSignal).toBeDefined();
    }
  });

  it("writing a mask: the same limit and signal", async () => {
    const png = await maskPng(new Uint8Array(SIDE * SIDE).fill(255), 60, 40);
    expect(png.length).toBeGreaterThan(8);

    const runs = magicks();
    expect(runs.length).toBeGreaterThan(0);
    for (const { options } of runs) {
      expect(options.timeout).toEqual(expect.any(Number));
      expect(options.timeout as number).toBeGreaterThan(0);
      expect(options.timeout as number).toBeLessThan(LOOP_LIMIT_MS);
      expect(options.killSignal).toBeDefined();
    }
  });
});
