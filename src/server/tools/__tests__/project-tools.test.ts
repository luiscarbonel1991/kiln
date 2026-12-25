import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MAKER_MODELS } from "@/domain/model-defaults";
import { parseProductPackage } from "@/domain/product-package";
import pkg from "../../../lib/__fixtures__/product-package.json";

// plan_project, create_project, deliver and import_products on stubbed
// repositories: the same plan New project would start, and refusals in words.

const parsed = parseProductPackage(pkg);
if (!parsed.ok) throw new Error("fixture package does not parse");
const product = parsed.products[0];

const s = vi.hoisted(() => ({ started: [] as unknown[] }));
vi.mock("@/server/product-repository", () => ({
  getProduct: async (_maker: unknown, id: string) =>
    id === product.id ? product : null,
  findProduct: async (_maker: unknown, ref: string) =>
    ref === product.id || ref === product.sku ? product : null,
  listProducts: async () => [product],
}));
vi.mock("@/server/maker-repository", () => ({
  getMakerPreferences: async () => ({ heroSetting: {} }),
  getMakerModels: async () => DEFAULT_MAKER_MODELS,
  rememberHeroSetting: async () => {},
  getCurrentMaker: async () => ({ id: "m1" }),
}));
vi.mock("@/server/project-repository", () => ({
  latestBriefs: async () => ({}),
  createProject: async (_maker: unknown, input: unknown) => {
    s.started.push(input);
    return "p9";
  },
}));
vi.mock("@/server/lessons", () => ({ keptMoves: async () => [] }));
vi.mock("@/server/product-reference", () => ({
  lookedReference: async () => ({ master: null, drawn: null }),
}));
vi.mock("@/server/project-frames", () => ({
  framedProjects: async () => [],
  projectFrames: async (_maker: unknown, id: string) => ({
    project: { id, name: "Kit", type: "listing-kit", phase: "plan" },
    frames: [],
  }),
  waitingProjectFrames: async () => ({ waiting: [], reference: false }),
}));
vi.mock("@/server/deliver/deliver-destination", () => ({
  deliverDestination: async (
    _maker: unknown,
    project: string,
    _destination: string,
    mocks?: string[],
  ) =>
    project === "p3" && !mocks?.includes("hero")
      ? {
          error: "Mock takes, not generated: Hero.",
          mocks: [{ key: "hero", label: "Hero" }],
        }
      : project === "p1" || project === "p3"
        ? { url: "https://stub.local/kit.zip", filename: "kit.zip", count: 7 }
        : { error: "Approve the hero first." },
}));

const { TOOLS } = await import("@/server/tools");
const { callTool } = await import("@/server/tools/registry");
const CTX = {
  maker: { id: "test" },
  tokenId: "t1",
  tokenName: "agent",
  canSpend: false,
};
const call = (name: string, args: unknown) => callTool(TOOLS, name, args, CTX);

afterEach(() => {
  s.started.length = 0;
});

describe("plan_project", () => {
  it("lists the frames a listing kit would start with, saving nothing", async () => {
    const answer = await call("plan_project", {
      product: product.id,
      type: "listing-kit",
      destinations: ["etsy"],
    });
    if (!answer.ok) throw new Error(answer.error);
    const data = answer.output.data as {
      destinations: {
        destination: string;
        frames: { frame: string; fill: string }[];
      }[];
      scenes: number;
    };
    expect(data.destinations[0].destination).toBe("etsy");
    expect(data.destinations[0].frames.map((f) => f.frame)).toContain(
      "etsy.hero",
    );
    expect(data.scenes).toBeGreaterThan(0);
    expect(s.started).toEqual([]);
  });

  it("names the look the project shows, and refuses one Kiln cannot draw", async () => {
    const answer = await call("plan_project", {
      product: product.id,
      type: "listing-kit",
      destinations: ["etsy"],
    });
    expect(answer).toMatchObject({
      ok: true,
      output: { data: { look: product.colours[0].name } },
    });
    expect(
      await call("plan_project", {
        product: product.id,
        type: "listing-kit",
        destinations: ["etsy"],
        look: { colour: product.colours[1].key },
      }),
    ).toEqual({
      ok: false,
      error: expect.stringContaining(
        "Kiln draws other colours from a design file",
      ),
    });
  });

  it("finds the product by its sku as well as its id", async () => {
    expect(
      await call("plan_project", {
        product: product.sku,
        type: "listing-kit",
        destinations: ["etsy"],
      }),
    ).toMatchObject({ ok: true });
  });

  it("refuses an unknown product", async () => {
    expect(
      await call("plan_project", {
        product: "nope",
        type: "listing-kit",
        destinations: ["etsy"],
      }),
    ).toEqual({ ok: false, error: "No product of yours has that id or SKU." });
  });
});

describe("create_project", () => {
  it("starts the project New project would, and answers its frames", async () => {
    const answer = await call("create_project", {
      product: product.id,
      type: "listing-kit",
      destinations: ["etsy"],
      off: ["etsy.gift"],
    });
    expect(answer).toMatchObject({
      ok: true,
      output: {
        data: {
          project: "p9",
          reference: false,
          next: expect.stringContaining("add_reference"),
        },
      },
    });
    expect(s.started).toHaveLength(1);
  });

  it("refuses a look the product does not offer", async () => {
    expect(
      await call("create_project", {
        product: product.id,
        type: "listing-kit",
        destinations: ["etsy"],
        look: { colour: "copper" },
      }),
    ).toEqual({
      ok: false,
      error: `${product.name} has no colour "copper".`,
    });
  });

  it("refuses a design project: it starts in the studio", async () => {
    expect(
      await call("create_project", {
        product: product.id,
        type: "design",
        destinations: ["etsy"],
      }),
    ).toMatchObject({ ok: false });
  });
});

describe("deliver", () => {
  it("answers the zip's link, or the refusal in words", async () => {
    expect(
      await call("deliver", { project: "p1", destination: "etsy" }),
    ).toMatchObject({
      ok: true,
      output: { data: { url: "https://stub.local/kit.zip", count: 7 } },
    });
    expect(
      await call("deliver", { project: "p2", destination: "etsy" }),
    ).toEqual({
      ok: false,
      error: "Approve the hero first.",
    });
  });
});

describe("deliver, with a mock run's takes", () => {
  it("says how to go on with them, for the maker to decide", async () => {
    const refused = await call("deliver", {
      project: "p3",
      destination: "etsy",
    });
    expect(refused).toMatchObject({
      ok: false,
      error: expect.stringContaining('mocks: ["hero"]'),
    });
    expect(
      await call("deliver", {
        project: "p3",
        destination: "etsy",
        mocks: ["hero"],
      }),
    ).toMatchObject({ ok: true });
  });
});

describe("import_products", () => {
  it("refuses what does not read as a package", async () => {
    expect(
      await call("import_products", { package: { products: "no" } }),
    ).toMatchObject({
      ok: false,
    });
  });
});
