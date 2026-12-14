import { beforeEach, describe, expect, it, vi } from "vitest";

// Mounting a product on its frame's setting, without a database: the mount
// repository is a record of calls, with a refusal of its own shape.
const mocks = vi.hoisted(() => {
  class MountRefusal extends Error {}
  return {
    MountRefusal,
    mountProduct: vi.fn(
      async (
        _maker: { id: string },
        _projectId: string,
        _ref: { destinationId: string; slotKey: string },
        _choices: unknown,
      ) => ({ outputUrl: "https://stub.local/mounts/m-1.png" }),
    ),
    refresh: vi.fn(),
  };
});

vi.mock("next/cache", () => ({ refresh: mocks.refresh }));
vi.mock("@/server/mount-repository", () => ({
  MountRefusal: mocks.MountRefusal,
  mountProduct: mocks.mountProduct,
}));

const { mountProductAction } = await import("@/app/actions/frame-mount");

const ask = {
  projectId: "project-1",
  destinationId: "etsy",
  slotKey: "hero",
  nudge: { dx: 0, dy: 0, size: 0 },
  front: "nothing",
  light: "matched",
};

beforeEach(() => {
  vi.clearAllMocks();
});

const settle = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ value }),
    (thrown: unknown) => ({ thrown }),
  );

describe("mountProductAction", () => {
  it("a mount passes only the frame and the choices, and answers ok", async () => {
    const choices = {
      nudge: { dx: 0.06, dy: -0.12, size: -0.08 },
      front: "covering",
      light: "photo",
    };
    expect(await mountProductAction({ ...ask, ...choices })).toEqual({
      ok: true,
    });
    expect(mocks.mountProduct).toHaveBeenCalledOnce();
    const [maker, projectId, ref, passed] = mocks.mountProduct.mock.calls[0];
    expect(maker).toMatchObject({ id: expect.any(String) });
    expect(projectId).toBe("project-1");
    expect(ref).toEqual({ destinationId: "etsy", slotKey: "hero" });
    expect(passed).toEqual(choices);
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("a refusal comes back as its words, never an error page", async () => {
    for (const words of [
      "Only a product made from a photo can be mounted.",
      "This frame has no setting to mount on.",
      "Cut out your product's photo first, on its page; it is free.",
      "Kiln is already mounting a product; try again in a moment.",
      "Kiln is busy mounting other products; try again in a moment.",
      "Kiln could not mount your product this time; nothing was spent. Try again.",
    ]) {
      mocks.mountProduct.mockRejectedValueOnce(new mocks.MountRefusal(words));
      expect(await mountProductAction(ask)).toEqual({ error: words });
    }
  });

  it("a nudge off its bounds or its 0.01 grid, a field the client should not send, or a bad frame is refused before anything runs", async () => {
    const { nudge: _, ...noNudge } = ask;
    for (const input of [
      { ...ask, nudge: { dx: 0.51, dy: 0, size: 0 } },
      { ...ask, nudge: { dx: 0, dy: -0.51, size: 0 } },
      { ...ask, nudge: { dx: 0, dy: 0, size: 0.31 } },
      { ...ask, nudge: { dx: 0, dy: 0, size: -0.31 } },
      { ...ask, nudge: { dx: 0.015, dy: 0, size: 0 } },
      { ...ask, nudge: { dx: 0, dy: 0, size: 0, tilt: 3 } },
      { ...ask, front: "everything" },
      { ...ask, light: "studio" },
      noNudge,
      { ...ask, destinationId: "etsy.hero" },
      { ...ask, destinationId: "" },
      { ...ask, slotKey: "" },
      { ...ask, projectId: "" },
      { ...ask, outputUrl: "https://stub.local/a.png" },
      { ...ask, photoUrl: "https://stub.local/p.png" },
      { ...ask, cutoutId: "cutout-1" },
      { ...ask, settingJobId: "job-1" },
      { ...ask, gain: [1, 1, 1] },
    ]) {
      const outcome = await settle(mountProductAction(input));
      expect(outcome).not.toEqual({ value: { ok: true } });
    }
    expect(mocks.mountProduct).not.toHaveBeenCalled();
  });
});
