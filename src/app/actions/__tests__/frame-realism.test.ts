import { beforeEach, describe, expect, it, vi } from "vitest";

// Turning a frame's dial from the board, without a database: the server
// function is a record of its calls (frame-realism.db.test.ts drives it).
const setFrameRealism = vi.fn(
  async (
    _maker: { id: string },
    _input: {
      projectId: string;
      destinationId: string;
      slotKey: string;
      realism: "composed" | "generated";
      everywhere: boolean;
    },
  ): Promise<void> => {},
);
const refresh = vi.fn();

vi.mock("next/cache", () => ({ refresh }));
vi.mock("@/server/frame-realism", () => ({ setFrameRealism }));

const { setFrameRealismAction } = await import("@/app/actions/frame-realism");

const ask = {
  projectId: "project-1",
  destinationId: "etsy",
  slotKey: "hero",
  realism: "composed",
  everywhere: false,
};

beforeEach(() => {
  vi.clearAllMocks();
});

const settle = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ value }),
    (thrown: unknown) => ({ thrown }),
  );

describe("setFrameRealismAction", () => {
  it("turning the dial sends the frame, the choice and whether it is for every frame", async () => {
    for (const input of [
      ask,
      { ...ask, realism: "generated" },
      { ...ask, everywhere: true },
    ]) {
      setFrameRealism.mockClear();
      expect(await setFrameRealismAction(input)).toBeUndefined();
      expect(setFrameRealism).toHaveBeenCalledOnce();
      const [maker, sent] = setFrameRealism.mock.calls[0];
      expect(maker).toMatchObject({ id: expect.any(String) });
      expect(sent).toEqual(input);
    }
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("a refusal comes back as its words, never an error page", async () => {
    for (const words of [
      "Composed is only for frames that show your product in a place; the model draws this one.",
      "Composed needs a product made from a photo; this one has none.",
      "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.",
      "Switch this frame on first.",
      "project not found",
    ]) {
      setFrameRealism.mockRejectedValueOnce(new Error(words));
      expect(await setFrameRealismAction(ask)).toEqual({ error: words });
    }
  });

  it("a bad choice is refused before the server", async () => {
    const { realism: _, ...noChoice } = ask;
    for (const input of [
      { ...ask, realism: "real" },
      { ...ask, realism: null },
      noChoice,
      { ...ask, everywhere: "yes" },
      { ...ask, destinationId: "etsy.hero" },
      { ...ask, destinationId: "" },
      { ...ask, slotKey: "" },
      { ...ask, slotKey: "x".repeat(65) },
      { ...ask, projectId: "" },
      { ...ask, makerId: "another-studio" },
    ]) {
      const outcome = await settle(setFrameRealismAction(input));
      expect(outcome).not.toEqual({ value: undefined });
    }
    expect(setFrameRealism).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});
