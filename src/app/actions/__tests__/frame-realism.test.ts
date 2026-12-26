import { beforeEach, describe, expect, it, vi } from "vitest";
import { type ProjectPlan, planProject, withSlotOff } from "@/domain/plan";
import { Product } from "@/domain/product";
import { CATALOG } from "@/lib/recipes";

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

// What the server function reads when a test runs it: a planned project, its
// product and whether this Kiln cuts out.
const kiln = vi.hoisted(() => ({ source: "photo", cutouts: true, off: false }));

vi.mock("next/cache", () => ({ refresh }));
vi.mock("@/server/frame-realism", () => ({ setFrameRealism }));
vi.mock("@/server/cutout-view", () => ({ cutoutsOn: () => kiln.cutouts }));
vi.mock("@/server/project-repository", () => ({
  loadProjectBoard: async () => ({
    product: { source: { kind: kiln.source } },
  }),
  changePlan: async (
    _maker: unknown,
    _id: string,
    change: (plan: ProjectPlan) => ProjectPlan,
  ) => {
    change(kiln.off ? withSlotOff(plan, ask, true) : plan);
  },
}));

const { setFrameRealismAction } = await import("@/app/actions/frame-realism");

const server = await vi.importActual<typeof import("@/server/frame-realism")>(
  "@/server/frame-realism",
);

const plan = planProject({
  product: Product.parse({
    id: "prod-a",
    sku: "AC-01",
    name: "Hallway piece",
    family: "Home",
    dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
    shape: "rounded rectangle",
    material: "birch plywood",
    treatment: "engraved",
    colours: [{ key: "birch", name: "Birch", face: "#E3C9A0" }],
    defaultColour: "birch",
    typography: { family: "Fraunces" },
    source: { kind: "photo", assetUrl: "https://storage.test/piece.png" },
  }),
  type: "launch",
  destinationIds: ["etsy"],
  catalog: CATALOG,
});
const ask = {
  projectId: "project-1",
  destinationId: "etsy",
  slotKey: "hero",
  realism: "composed",
  everywhere: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(kiln, { source: "photo", cutouts: true, off: false });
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

  it("each refusal comes back as its words, never an error page", async () => {
    const words = {
      place:
        "Composed is only for frames that show your product in a place; the model draws this one.",
      photo: "Composed needs a product made from a photo; this one has none.",
      cutouts:
        "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.",
      off: "Switch this frame on first.",
    };
    const refused = async (over: Partial<typeof ask> = {}) => {
      setFrameRealism.mockImplementationOnce(server.setFrameRealism);
      return setFrameRealismAction({ ...ask, ...over });
    };
    expect(await refused({ slotKey: "detail" })).toEqual({
      error: words.place,
    });
    kiln.cutouts = false;
    expect(await refused()).toEqual({ error: words.cutouts });
    kiln.source = "vector";
    expect(await refused()).toEqual({ error: words.photo });
    kiln.off = true;
    expect(await refused({ realism: "generated" })).toEqual({
      error: words.off,
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("what nobody expected is never shown as its text", async () => {
    const raw = "Invalid `prisma.project.findFirst()` invocation: host db:5432";
    setFrameRealism.mockRejectedValueOnce(new Error(raw));
    expect(await settle(setFrameRealismAction(ask))).toEqual({
      thrown: expect.objectContaining({ message: raw }),
    });
    expect(refresh).not.toHaveBeenCalled();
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
