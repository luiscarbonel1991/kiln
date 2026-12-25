import { describe, expect, it, vi } from "vitest";

// Opening a project in the editor carries which of the takes on show a mock
// run made: the loose studio is never polled, so this is its only word.
const SHOWN = "https://storage.test/cards/shown.png";
const OLDER = "https://storage.test/cards/older.png";
const loadProject = vi.fn(async (_maker: unknown, id: string) =>
  id === "p-1"
    ? { id, cards: [{ outputs: [SHOWN, OLDER] }, { outputs: [] }] }
    : null,
);
const mockTakes = vi.fn(
  async (_maker: unknown, _id: string, outputs: string[]) => outputs,
);
vi.mock("@/server/project-repository", async (original) => ({
  ...(await original<typeof import("@/server/project-repository")>()),
  loadProject,
}));
vi.mock("@/server/generation-repository", async (original) => ({
  ...(await original<typeof import("@/server/generation-repository")>()),
  mockTakes,
}));

const { loadProjectAction } = await import("@/app/actions/project");

describe("opening a project in the editor", () => {
  it("names the mock's takes among those its cards show", async () => {
    expect(await loadProjectAction("p-1")).toMatchObject({
      id: "p-1",
      mocks: [SHOWN],
    });
  });

  it("asks nothing of a project that is not this studio's", async () => {
    mockTakes.mockClear();
    expect(await loadProjectAction("p-2")).toBeNull();
    expect(mockTakes).not.toHaveBeenCalled();
  });
});
