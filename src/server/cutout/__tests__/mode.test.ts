import { afterEach, describe, expect, it, vi } from "vitest";

// Which segmenter this Kiln runs: the model on this machine, a stand-in or
// none. The environment is read when @/lib/env loads, so a case that changes
// it loads the modules again.
const saved = {
  cutout: process.env.KILN_CUTOUT,
  providers: process.env.KILN_PROVIDERS,
};

function restore(name: "KILN_CUTOUT" | "KILN_PROVIDERS", value?: string) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  restore("KILN_CUTOUT", saved.cutout);
  restore("KILN_PROVIDERS", saved.providers);
  vi.resetModules();
});

async function modeWith(cutout: string | undefined, providers: string) {
  restore("KILN_CUTOUT", cutout);
  process.env.KILN_PROVIDERS = providers;
  vi.resetModules();
  return import("@/server/cutout/mode");
}

describe("the cut-out's mode", () => {
  it("with nothing set it is the stand-in on mock providers and the local model otherwise", async () => {
    const { cutoutModeOf } = await import("@/server/cutout/mode");
    expect(cutoutModeOf(undefined, "mock")).toBe("fake");
    expect(cutoutModeOf(undefined, "live")).toBe("local");

    expect((await modeWith(undefined, "mock")).cutoutMode()).toBe("fake");
    expect((await modeWith(undefined, "live")).cutoutMode()).toBe("local");
  });

  it("a value set wins over the provider mode", async () => {
    const { cutoutModeOf } = await import("@/server/cutout/mode");
    expect(cutoutModeOf("local", "mock")).toBe("local");
    expect(cutoutModeOf("fake", "live")).toBe("fake");
    expect(cutoutModeOf("off", "mock")).toBe("off");
    expect(cutoutModeOf("off", "live")).toBe("off");

    expect((await modeWith("local", "mock")).cutoutMode()).toBe("local");
    expect((await modeWith("fake", "live")).cutoutMode()).toBe("fake");
    expect((await modeWith("off", "live")).cutoutMode()).toBe("off");
  });

  it("an empty value is not set", async () => {
    expect((await modeWith("", "mock")).cutoutMode()).toBe("fake");
    expect((await modeWith("", "live")).cutoutMode()).toBe("local");
    restore("KILN_CUTOUT", "");
    vi.resetModules();
    const { env } = await import("@/lib/env");
    expect(env.KILN_CUTOUT).toBeUndefined();
  });

  it("any other value is refused when the environment is read", async () => {
    process.env.KILN_CUTOUT = "cloud";
    vi.resetModules();
    await expect(import("@/lib/env")).rejects.toThrow(/KILN_CUTOUT/);
  });

  it("the test setup pins the stand-in", async () => {
    expect(saved.cutout).toBe("fake");
    const { cutoutMode, currentSegmenterId } = await import(
      "@/server/cutout/mode"
    );
    expect(cutoutMode()).toBe("fake");
    expect(currentSegmenterId()).toBe("fake");
  });

  it("each mode names the segmenter its rows record, and off names none", async () => {
    const { SEGMENTER_IDS } = await import("@/server/cutout/mode");
    expect(SEGMENTER_IDS).toEqual({
      local: "birefnet-lite@de15b22",
      fake: "fake",
    });
    expect((await modeWith("local", "mock")).currentSegmenterId()).toBe(
      "birefnet-lite@de15b22",
    );
    expect((await modeWith("off", "mock")).currentSegmenterId()).toBeNull();
  });
});
