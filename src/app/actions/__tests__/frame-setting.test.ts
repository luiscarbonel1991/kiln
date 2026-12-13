import { beforeEach, describe, expect, it, vi } from "vitest";

// Asking for a frame's setting, and for a free second look, without a
// database: the queue and the setting repository are records of calls.
const enqueueSetting = vi.fn(
  async (
    _maker: { id: string },
    _input: {
      projectId: string;
      destinationId: string;
      slotKey: string;
      shownMaxMicros: number;
    },
  ) => ({ batchId: "batch-1", queued: 1, skipped: [] as string[] }),
);
const recheckSetting = vi.fn(
  async (
    _maker: { id: string },
    _projectId: string,
    _ref: { destinationId: string; slotKey: string },
  ) => ({ status: "found" }),
);
const refresh = vi.fn();

vi.mock("next/cache", () => ({ refresh }));
vi.mock("@/server/generation-queue", async (original) => ({
  ...(await original<typeof import("@/server/generation-queue")>()),
  enqueueSetting,
}));
vi.mock("@/server/setting-repository", async (original) => ({
  ...(await original<typeof import("@/server/setting-repository")>()),
  recheckSetting,
}));

const { lookAgainSettingAction, makeSettingAction } = await import(
  "@/app/actions/frame-setting"
);
const { QueueRefusal } = await import("@/server/generation-repository");
const { SettingRefusal } = await import("@/server/setting-repository");

const ask = {
  projectId: "project-1",
  destinationId: "etsy",
  slotKey: "hero",
  shownMaxMicros: 270_000,
};

beforeEach(() => {
  vi.clearAllMocks();
});

// What an action gave back, or what it threw.
const settle = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ value }),
    (thrown: unknown) => ({ thrown }),
  );

describe("makeSettingAction", () => {
  it("making a setting sends the shown price and answers how many were queued", async () => {
    expect(await makeSettingAction(ask)).toEqual({ queued: 1 });
    expect(enqueueSetting).toHaveBeenCalledOnce();
    const [maker, input] = enqueueSetting.mock.calls[0];
    expect(maker).toMatchObject({ id: expect.any(String) });
    expect(input).toEqual(ask);
    expect(refresh).toHaveBeenCalled();
  });

  it("a refusal comes back as its words, never an error page", async () => {
    for (const words of [
      "Only a frame set in a place has a setting of its own.",
      "The setting for this frame is already in the queue.",
      "Over this month's limit: ask Ana.",
    ]) {
      enqueueSetting.mockRejectedValueOnce(
        new QueueRefusal("not-in-plan", words),
      );
      expect(await makeSettingAction(ask)).toEqual({ error: words });
    }
  });

  it("a frame id with a dot, a missing price or an unknown field is refused before anything runs", async () => {
    const { shownMaxMicros: _, ...noPrice } = ask;
    for (const input of [
      { ...ask, destinationId: "etsy.hero" },
      { ...ask, destinationId: "" },
      { ...ask, destinationId: "x".repeat(65) },
      { ...ask, slotKey: "" },
      { ...ask, slotKey: "x".repeat(65) },
      { ...ask, projectId: "" },
      noPrice,
      { ...ask, shownMaxMicros: -1 },
      { ...ask, shownMaxMicros: 1.5 },
      { ...ask, promptOverride: "a prompt of the client's" },
      { ...ask, model: { provider: "openai", model: "gpt-image-2" } },
    ]) {
      const outcome = await settle(makeSettingAction(input));
      expect(outcome).not.toEqual({ value: { queued: 1 } });
    }
    expect(enqueueSetting).not.toHaveBeenCalled();
  });
});

describe("lookAgainSettingAction", () => {
  const frame = {
    projectId: "project-1",
    destinationId: "etsy",
    slotKey: "hero",
  };

  it("looking again answers ok, or the refusal's words", async () => {
    expect(await lookAgainSettingAction(frame)).toEqual({ ok: true });
    expect(recheckSetting).toHaveBeenCalledOnce();
    const [, projectId, ref] = recheckSetting.mock.calls[0];
    expect(projectId).toBe("project-1");
    expect(ref).toEqual({ destinationId: "etsy", slotKey: "hero" });

    for (const words of [
      "This frame has no setting to look at.",
      "That setting could not be fetched.",
    ]) {
      recheckSetting.mockRejectedValueOnce(new SettingRefusal(words));
      expect(await lookAgainSettingAction(frame)).toEqual({ error: words });
    }
  });

  it("a frame id with a dot is refused before anything is looked at", async () => {
    const outcome = await settle(
      lookAgainSettingAction({ ...frame, destinationId: "etsy.hero" }),
    );
    expect(outcome).not.toEqual({ value: { ok: true } });
    expect(recheckSetting).not.toHaveBeenCalled();
  });
});
