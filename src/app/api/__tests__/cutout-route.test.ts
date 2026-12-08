import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type CutoutView, cutoutPanel, failureWords } from "@/lib/cutout-words";

// The panel's poll, without a database: the view is the one the page's props
// are made from (cutout-view), stubbed here.
const VIEW: CutoutView = {
  photoUrl: "https://storage.test/products/front.png",
  state: "done",
  maskUrl: "https://storage.test/masks/front.png",
  segmenter: "fake",
  reason: null,
  modelReady: true,
};
const productCutout = vi.fn(
  async (
    _maker: { id: string },
    productId: string,
  ): Promise<CutoutView | null> => (productId === "row-1" ? VIEW : null),
);
// Who is signed in: a stand-in studio's owner, with or without a database.
vi.mock("@/server/session", () => ({
  requireMaker: async () => ({
    id: "test",
    slug: "test",
    name: "Test",
    member: { id: "m1", userId: "u1", role: "owner" },
  }),
  denyWithoutSession: async () => null,
}));

vi.mock("@/server/cutout-view", async (original) => ({
  ...(await original<typeof import("@/server/cutout-view")>()),
  productCutout,
}));

const route = await import("@/app/api/products/[id]/cutout/route");

const poll = (id: string) =>
  route.GET(new Request(`http://localhost/api/products/${id}/cutout`), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  productCutout.mockClear();
});

describe("GET /api/products/:id/cutout", () => {
  it("the poll answers the same view as the page's, never cached", async () => {
    const response = await poll("row-1");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(VIEW);
    expect(productCutout.mock.calls).toEqual([
      [expect.objectContaining({ id: "test" }), "row-1"],
    ]);
  });

  it("a cut-out whose process died reaches the poll as its reason's code, and nothing of how it ended", async () => {
    for (const reason of ["memory", "crashed"]) {
      const failed: CutoutView = {
        ...VIEW,
        state: "failed",
        maskUrl: null,
        segmenter: "birefnet-lite@de15b22",
        reason,
      };
      productCutout.mockResolvedValueOnce(failed);
      const response = await poll("row-1");
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const body = (await response.json()) as CutoutView;
      expect(body).toEqual(failed);
      // The words are made in the browser from the code the poll carries.
      expect(cutoutPanel(body)).toMatchObject({
        sentence: `Kiln could not cut out this photo: ${failureWords(reason)}`,
        button: { label: "Try again", testId: "cutout-retry" },
      });
      expect(failureWords(reason)).not.toBe(failureWords("other"));
    }
  });

  it("the poll answers 404 for a product with no photo or no such product", async () => {
    const response = await poll("row-typed-or-unknown");
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      error: "That product no longer exists.",
    });
    expect(productCutout).toHaveBeenCalledOnce();
  });

  it("it only reads: the route takes GET and no other method changes anything", async () => {
    const handlers = route as Record<string, unknown>;
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const handler = handlers[method];
      if (handler === undefined) continue;
      const response = await (
        handler as (request: Request, context: unknown) => Promise<Response>
      )(new Request("http://localhost/api/products/row-1/cutout", { method }), {
        params: Promise.resolve({ id: "row-1" }),
      });
      expect(response.status).toBe(405);
    }
    expect(productCutout).not.toHaveBeenCalled();
  });
});

// The mask is shown on the product's page and nowhere else: not in the
// package download, the token API, MCP or the chat's tools.
describe("where a cut-out can be read", () => {
  const root = process.cwd();
  function sources(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        return name === "__tests__" || name === "__evals__"
          ? []
          : sources(path);
      }
      return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });
  }
  const NAMES = /cutout|cut-out|photoCutout|maskUrl/i;

  it("no other route, tool, package or chat module names the cut-out", () => {
    const poll = "src/app/api/products/[id]/cutout/route.ts";
    const elsewhere = [
      ...sources(join(root, "src/app/api")),
      ...sources(join(root, "src/app/products/[id]/package")),
      ...sources(join(root, "src/server/tools")),
      ...sources(join(root, "src/server/mcp")),
      ...sources(join(root, "src/server/chat")),
      join(root, "src/server/http-api.ts"),
    ]
      .map((path) => relative(root, path))
      .filter((path) => path !== poll);
    expect(elsewhere.length).toBeGreaterThan(20);
    expect(existsSync(join(root, poll))).toBe(true);
    expect(
      elsewhere.filter((path) =>
        NAMES.test(readFileSync(join(root, path), "utf8")),
      ),
    ).toEqual([]);
  });
});
