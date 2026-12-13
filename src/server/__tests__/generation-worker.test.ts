import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { costFromUsage, toMicros } from "@/domain/generation-cost";
import type { SceneMarker } from "@/domain/scene-marker";
import type {
  EditBytesResult,
  ImageProvider,
  VideoBytesResult,
  VideoProvider,
} from "@/providers/interfaces";
import type { ClaimedJob } from "@/server/generation-repository";
import {
  createWorker,
  runJob,
  type WorkerDeps,
} from "@/server/generation-worker";

const request = {
  kind: "image",
  masterAssetUrl: "https://stub.local/plate.png",
  prompt: "a scene",
  imageInputs: [],
  negative: "",
  model: {
    provider: "openai",
    model: "gpt-image-2",
    aspect: "1:1",
    guidance: 7.5,
    strength: 0.65,
  },
};

const claimed = (
  id: string,
  attempt = 1,
  route: unknown = null,
): ClaimedJob => ({
  id,
  leaseToken: `t-${id}`,
  attempt,
  maxAttempts: 2,
  makerId: "maker",
  projectId: "p",
  cardId: id,
  request,
  route,
  estimateMicros: 231_000,
  memberId: null,
});

const bytes: EditBytesResult = {
  bytes: new Uint8Array([1, 2, 3]),
  mime: "image/png",
  model: "gpt-image-2",
  usage: { inputTextTokens: 200, inputImageTokens: 1000, outputTokens: 4000 },
};

type EditOptions = { timeoutMs: number; beforeCall?: () => Promise<void> };

// The stub provider calls beforeCall right before its "paid request", like the
// OpenAI adapter does.
function deps(overrides: Partial<WorkerDeps> = {}) {
  const calls: string[] = [];
  const editBytes = vi.fn(
    async (_input: unknown, options: EditOptions): Promise<EditBytesResult> => {
      await options.beforeCall?.();
      calls.push("edit");
      return bytes;
    },
  );
  const provider = { id: "openai", editBytes } as unknown as ImageProvider;
  const d: WorkerDeps = {
    mode: "live",
    concurrency: 2,
    leaseSec: 120,
    renewMs: 60_000,
    sweepMs: 60_000,
    callTimeoutMs: 180_000,
    claimJobs: vi.fn(async () => []),
    renewLease: vi.fn(async () => true),
    markCallStarted: vi.fn(async () => {
      calls.push("mark");
      return true;
    }),
    recordCost: vi.fn(async () => {
      calls.push("cost");
    }),
    completeJob: vi.fn(async () => {
      calls.push("complete");
      return true;
    }),
    failJob: vi.fn(async () => true),
    requeueExpired: vi.fn(async () => 0),
    fallBack: vi.fn(async () => true),
    runnable: () => true,
    overCap: vi.fn(async () => false),
    provider: () => provider,
    videoProvider: () => undefined,
    storeAsset: vi.fn(async () => {
      calls.push("store");
      return "https://storage/out.png";
    }),
    log: () => {},
    ...overrides,
  };
  return { d, calls, editBytes };
}

let workers: { stop(): void }[] = [];
afterEach(() => {
  for (const w of workers) w.stop();
  workers = [];
});

// A provider that answers with an HTTP error after the call went out.
const answering = (error: Error) =>
  vi.fn(async (_input: unknown, options: EditOptions) => {
    await options.beforeCall?.();
    throw error;
  });

describe("runJob", () => {
  it("records the cost before storing, then completes", async () => {
    const { d, calls } = deps();
    await runJob(d, claimed("a"));
    expect(calls).toEqual(["mark", "edit", "cost", "store", "complete"]);
    expect(d.recordCost).toHaveBeenCalledWith("a", bytes.usage, 129_000);
    expect(d.completeJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      "https://storage/out.png",
      null,
    );
  });

  it("checks an image take before it lands, and lands it with its check", async () => {
    const check = {
      status: "passed" as const,
      engine: "fake",
      lines: [],
      problems: [],
      notes: [],
      checkedAt: "2026-11-02T10:00:00.000Z",
    };
    const checkTake = vi.fn(async () => check);
    const { d, calls } = deps({ checkTake });
    await runJob(d, claimed("a"));
    expect(calls).toEqual(["mark", "edit", "cost", "store", "complete"]);
    expect(checkTake).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a" }),
      expect.objectContaining({ kind: "image" }),
      { url: "https://storage/out.png", bytes: bytes.bytes, mime: "image/png" },
    );
    expect(d.completeJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      "https://storage/out.png",
      check,
    );
  });

  describe("the look at a scene", () => {
    const check = {
      status: "passed" as const,
      engine: "fake",
      lines: [],
      problems: [],
      notes: [],
      checkedAt: "2026-11-12T10:00:00.000Z",
    };
    const looked = (id: string): ClaimedJob => ({
      ...claimed(id),
      request: {
        ...request,
        look: { provider: "openai", model: "gpt-6.1-sol" },
      },
    });
    const usage = {
      inputTextTokens: 1500,
      inputImageTokens: 0,
      outputTokens: 300,
    };

    it("flags the take, fails its check and adds what the look cost", async () => {
      const lookAtScene = vi.fn(
        async (_m: unknown, _url: string, beforeCall: () => Promise<void>) => {
          await beforeCall();
          return {
            answer: {
              plausible: false,
              problems: [{ what: "The glass has no foot.", where: "centre" }],
            },
            model: "gpt-6.1-sol",
            usage,
          };
        },
      );
      const { d } = deps({ checkTake: vi.fn(async () => check), lookAtScene });
      await runJob(d, looked("a"));
      expect(lookAtScene).toHaveBeenCalledWith(
        { provider: "openai", model: "gpt-6.1-sol" },
        "https://storage/out.png",
        expect.any(Function),
      );
      // 1,500 in at $2 and 300 out at $10 per million: $0.006.
      expect(d.recordCost).toHaveBeenLastCalledWith("a", undefined, 6_000);
      expect(d.completeJob).toHaveBeenCalledWith(
        "a",
        "t-a",
        "https://storage/out.png",
        expect.objectContaining({
          status: "failed",
          problems: ["looks off: The glass has no foot."],
          look: expect.objectContaining({
            status: "flagged",
            model: "gpt-6.1-sol",
            costMicros: 6_000,
          }),
        }),
      );
    });

    it("a clear look keeps the verdict and says who looked", async () => {
      const { d } = deps({
        checkTake: vi.fn(async () => check),
        lookAtScene: vi.fn(async () => ({
          answer: { plausible: true, problems: [] },
          model: "gpt-6.1-sol",
          usage,
        })),
      });
      await runJob(d, looked("a"));
      expect(d.completeJob).toHaveBeenCalledWith(
        "a",
        "t-a",
        "https://storage/out.png",
        expect.objectContaining({
          status: "passed",
          look: expect.objectContaining({ status: "clear" }),
        }),
      );
    });

    it("a look the provider refuses lands the take unseen and costs nothing", async () => {
      const { d } = deps({
        checkTake: vi.fn(async () => check),
        lookAtScene: vi.fn(
          async (_m: unknown, _u: string, beforeCall: () => Promise<void>) => {
            await beforeCall();
            throw Object.assign(new Error("bad request"), { status: 400 });
          },
        ),
      });
      await runJob(d, looked("a"));
      expect(d.recordCost).toHaveBeenCalledTimes(1);
      expect(d.failJob).not.toHaveBeenCalled();
      expect(d.completeJob).toHaveBeenCalledWith(
        "a",
        "t-a",
        "https://storage/out.png",
        expect.objectContaining({
          status: "passed",
          look: expect.objectContaining({ status: "unseen" }),
        }),
      );
    });

    it("a look that got no answer may have been charged: its allowance is counted", async () => {
      const { d } = deps({
        checkTake: vi.fn(async () => check),
        lookAtScene: vi.fn(
          async (_m: unknown, _u: string, beforeCall: () => Promise<void>) => {
            await beforeCall();
            throw new Error("socket hang up");
          },
        ),
      });
      await runJob(d, looked("a"));
      // 3,000 in at $2 and 1,500 out at $10 per million: $0.021.
      expect(d.recordCost).toHaveBeenLastCalledWith("a", undefined, 21_000);
      expect(d.completeJob).toHaveBeenCalledWith(
        "a",
        "t-a",
        "https://storage/out.png",
        expect.objectContaining({
          look: expect.objectContaining({
            status: "unseen",
            costMicros: 21_000,
          }),
        }),
      );
    });

    it("nothing looks at a take whose request asks for none, or that Kiln does not check", async () => {
      const lookAtScene = vi.fn();
      const unasked = deps({
        checkTake: vi.fn(async () => check),
        lookAtScene,
      });
      await runJob(unasked.d, claimed("a"));
      const unchecked = deps({
        checkTake: vi.fn(async () => null),
        lookAtScene,
      });
      await runJob(unchecked.d, looked("b"));
      expect(lookAtScene).not.toHaveBeenCalled();
    });
  });

  it("a check that throws or stalls lands the take unchecked, never failed", async () => {
    const thrown = deps({
      checkTake: vi.fn(async () => {
        throw new Error("vision crashed");
      }),
    });
    await runJob(thrown.d, claimed("a"));
    expect(thrown.d.failJob).not.toHaveBeenCalled();
    expect(thrown.d.completeJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      "https://storage/out.png",
      expect.objectContaining({
        status: "unchecked",
        unchecked: "the check could not run",
      }),
    );
    const stalled = deps({
      checkTake: () => new Promise(() => {}),
      checkTimeoutMs: 5,
    });
    await runJob(stalled.d, claimed("b"));
    expect(stalled.d.completeJob).toHaveBeenCalledWith(
      "b",
      "t-b",
      "https://storage/out.png",
      expect.objectContaining({ unchecked: "the check took too long" }),
    );
  });

  it("retries storage in-process, never the paid call", async () => {
    let tries = 0;
    const { d, editBytes } = deps({
      storeAsset: vi.fn(async () => {
        tries++;
        if (tries === 1) throw new Error("S3 hiccup");
        return "https://storage/out.png";
      }),
    });
    await runJob(d, claimed("a"));
    expect(editBytes).toHaveBeenCalledTimes(1);
    expect(d.completeJob).toHaveBeenCalled();
  });

  it("a storage failure after a paid call is final: cost kept, no retry", async () => {
    const { d, editBytes } = deps({
      storeAsset: vi.fn(async () => {
        throw new Error("S3 down");
      }),
    });
    await runJob(d, claimed("a"));
    expect(editBytes).toHaveBeenCalledTimes(1);
    expect(d.recordCost).toHaveBeenCalled();
    expect(d.failJob).toHaveBeenCalledWith("a", "t-a", "S3 down", {
      retry: false,
      mayBeCharged: true,
    });
  });

  it("a failure the provider answered is retried once; a permanent one is not", async () => {
    const busy = Object.assign(new Error("busy"), { status: 503 });
    const one = deps();
    one.editBytes.mockImplementationOnce(answering(busy));
    await runJob(one.d, claimed("a", 1));
    expect(one.d.failJob).toHaveBeenCalledWith("a", "t-a", "busy", {
      retry: true,
      mayBeCharged: false,
    });

    const two = deps();
    two.editBytes.mockImplementationOnce(answering(busy));
    await runJob(two.d, claimed("a", 2));
    expect(two.d.failJob).toHaveBeenCalledWith("a", "t-a", "busy", {
      retry: false,
      mayBeCharged: false,
    });

    const three = deps();
    three.editBytes.mockImplementationOnce(
      answering(Object.assign(new Error("rejected"), { status: 400 })),
    );
    await runJob(three.d, claimed("a", 1));
    expect(three.d.failJob).toHaveBeenCalledWith("a", "t-a", "rejected", {
      retry: false,
      mayBeCharged: false,
    });
  });

  it("a call with no answer (timeout) may have been charged: final, never retried", async () => {
    const { d, editBytes } = deps();
    editBytes.mockImplementationOnce(
      answering(new Error("Request timed out.")),
    );
    await runJob(d, claimed("a", 1));
    expect(d.failJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      expect.stringContaining("may have been charged"),
      { retry: false, mayBeCharged: true },
    );
  });

  it("a failure before the call (fetching the reference) is still retried", async () => {
    const { d, editBytes } = deps();
    editBytes.mockRejectedValueOnce(new Error("fetch failed"));
    await runJob(d, claimed("a", 1));
    expect(d.markCallStarted).not.toHaveBeenCalled();
    expect(d.failJob).toHaveBeenCalledWith("a", "t-a", "fetch failed", {
      retry: true,
      mayBeCharged: false,
    });
  });

  it("no call mark, no call: a lost lease stops it before paying", async () => {
    const { d, calls } = deps({ markCallStarted: vi.fn(async () => false) });
    await runJob(d, claimed("a", 1));
    expect(calls).not.toContain("edit");
    expect(d.failJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      expect.stringContaining("nothing was spent"),
      { retry: false, mayBeCharged: false },
    );
  });

  it("a paid answer without an image keeps its cost and fails for good", async () => {
    const { d, editBytes } = deps();
    editBytes.mockImplementationOnce(async (_input, options) => {
      await options.beforeCall?.();
      return { ...bytes, bytes: null };
    });
    await runJob(d, claimed("a", 1));
    expect(d.recordCost).toHaveBeenCalledWith("a", bytes.usage, 129_000);
    expect(d.storeAsset).not.toHaveBeenCalled();
    expect(d.failJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      "The provider returned no image.",
      { retry: false, mayBeCharged: true },
    );
  });

  it("failing to record the cost never loses the image", async () => {
    const { d } = deps({
      recordCost: vi.fn(async () => {
        throw new Error("db blip");
      }),
    });
    await runJob(d, claimed("a"));
    expect(d.completeJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      "https://storage/out.png",
      null,
    );
  });

  it("a Gemini job records its measured cost from Gemini's usage", async () => {
    const gemini = {
      bytes: new Uint8Array([1]),
      mime: "image/png",
      model: "gemini-3.1-flash-image",
      usage: {
        inputTextTokens: 300,
        inputImageTokens: 1100,
        outputTokens: 1120,
        outputTextTokens: 80,
      },
    };
    const editBytes = vi.fn(async (_i: unknown, o: EditOptions) => {
      await o.beforeCall?.();
      return gemini;
    });
    const { d } = deps({
      provider: () => ({ id: "google", editBytes }) as unknown as ImageProvider,
    });
    await runJob(d, {
      ...claimed("g"),
      request: {
        ...request,
        model: { ...request.model, provider: "google", model: gemini.model },
      },
    });
    // 1,400 in at $0.50, 1,120 image out at $60, 80 text out at $3 per 1M.
    expect(d.recordCost).toHaveBeenCalledWith("g", gemini.usage, 68_140);
    expect(d.completeJob).toHaveBeenCalled();
  });

  it("a blocked Gemini image keeps its cost and says why", async () => {
    const editBytes = vi.fn(async (_i: unknown, o: EditOptions) => {
      await o.beforeCall?.();
      return {
        bytes: null,
        mime: "image/png",
        model: "gemini-3.1-flash-image",
        usage: {
          inputTextTokens: 300,
          inputImageTokens: 1100,
          outputTokens: 0,
        },
        refusal: "Gemini returned no image: IMAGE_SAFETY",
      };
    });
    const { d } = deps({
      provider: () => ({ id: "google", editBytes }) as unknown as ImageProvider,
    });
    await runJob(d, {
      ...claimed("b"),
      request: {
        ...request,
        model: {
          ...request.model,
          provider: "google",
          model: "gemini-3.1-flash-image",
        },
      },
    });
    expect(d.recordCost).toHaveBeenCalledWith("b", expect.anything(), 700);
    expect(d.failJob).toHaveBeenCalledWith(
      "b",
      "t-b",
      "Gemini returned no image: IMAGE_SAFETY.",
      { retry: false, mayBeCharged: true },
    );
  });

  it("over the monthly cap, a live job fails without calling the provider", async () => {
    const { d, editBytes } = deps({ overCap: vi.fn(async () => true) });
    await runJob(d, claimed("a"));
    expect(editBytes).not.toHaveBeenCalled();
    expect(d.failJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      "This month's spending cap was reached.",
      { retry: false, mayBeCharged: false },
    );
  });
});

describe("runJob along a route", () => {
  const flash = {
    provider: "google" as const,
    model: "gemini-3.1-flash-image",
  };
  const older = {
    provider: "openai" as const,
    model: "gpt-image-1.5",
    quality: "medium" as const,
  };
  const routed = (id: string, next: unknown[]) =>
    claimed(id, 1, { next, switched: [] });

  it("an answered failure moves to the next model instead of failing", async () => {
    const { d, editBytes } = deps();
    editBytes.mockImplementationOnce(
      answering(Object.assign(new Error("busy"), { status: 503 })),
    );
    await runJob(d, routed("a", [flash]));
    expect(d.fallBack).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a" }),
      { to: flash, rest: [], reason: "OpenAI answered 503" },
      d.runnable,
    );
    expect(d.failJob).not.toHaveBeenCalled();
  });

  it("a rejected key skips the rest of that provider", async () => {
    const { d, editBytes } = deps();
    editBytes.mockImplementationOnce(
      answering(Object.assign(new Error("bad key"), { status: 401 })),
    );
    await runJob(d, routed("a", [older, flash]));
    expect(d.fallBack).toHaveBeenCalledWith(
      expect.anything(),
      { to: flash, rest: [], reason: "OpenAI rejected the API key" },
      d.runnable,
    );
  });

  it("a call with no answer stays final: it may have been charged", async () => {
    const { d, editBytes } = deps();
    editBytes.mockImplementationOnce(
      answering(new Error("Request timed out.")),
    );
    await runJob(d, routed("a", [flash]));
    expect(d.fallBack).not.toHaveBeenCalled();
    expect(d.failJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      expect.stringContaining("may have been charged"),
      { retry: false, mayBeCharged: true },
    );
  });

  it("a paid answer without an image never moves: one charged call per frame", async () => {
    const { d, editBytes } = deps();
    editBytes.mockImplementationOnce(async (_input, options) => {
      await options.beforeCall?.();
      return { ...bytes, bytes: null };
    });
    await runJob(d, routed("a", [flash]));
    expect(d.fallBack).not.toHaveBeenCalled();
    expect(d.failJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      "The provider returned no image.",
      { retry: false, mayBeCharged: true },
    );
  });

  it("a bad request stops; so does a route with nothing that may run", async () => {
    const bad = deps();
    bad.editBytes.mockImplementationOnce(
      answering(Object.assign(new Error("rejected"), { status: 400 })),
    );
    await runJob(bad.d, routed("a", [flash]));
    expect(bad.d.fallBack).not.toHaveBeenCalled();

    const none = deps({ runnable: () => false });
    none.editBytes.mockImplementationOnce(
      answering(Object.assign(new Error("busy"), { status: 503 })),
    );
    await runJob(none.d, routed("a", [flash]));
    expect(none.d.fallBack).not.toHaveBeenCalled();
    expect(none.d.failJob).toHaveBeenCalledWith("a", "t-a", "busy", {
      retry: true,
      mayBeCharged: false,
    });
  });

  it("a move that could not be written fails the job as usual", async () => {
    const { d, editBytes } = deps({ fallBack: vi.fn(async () => false) });
    editBytes.mockImplementationOnce(
      answering(Object.assign(new Error("busy"), { status: 503 })),
    );
    await runJob(d, routed("a", [flash]));
    expect(d.failJob).toHaveBeenCalledWith("a", "t-a", "busy", {
      retry: true,
      mayBeCharged: false,
    });
  });

  it("over the monthly cap, nothing runs and nothing moves", async () => {
    const { d, calls } = deps({ overCap: vi.fn(async () => true) });
    await runJob(d, routed("a", [flash]));
    expect(calls).not.toContain("edit");
    expect(d.fallBack).not.toHaveBeenCalled();
  });
});

describe("createWorker", () => {
  it("runs the queue to the end, never more than `concurrency` at once", async () => {
    const queue = ["a", "b", "c", "d", "e"].map((id) => claimed(id));
    let running = 0;
    let peak = 0;
    const { d } = deps({
      claimJobs: vi.fn(async (_mode, limit) => queue.splice(0, limit)),
      storeAsset: vi.fn(async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return "https://storage/out.png";
      }),
    });
    const worker = createWorker(d);
    workers.push(worker);
    worker.wake();
    await worker.idle();
    expect(d.completeJob).toHaveBeenCalledTimes(5);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("a claim error does not stop the worker; the next wake claims again", async () => {
    const queue = [claimed("a")];
    let first = true;
    const { d } = deps({
      claimJobs: vi.fn(async (_mode, limit) => {
        if (first) {
          first = false;
          throw new Error("db blip");
        }
        return queue.splice(0, limit);
      }),
    });
    const worker = createWorker(d);
    workers.push(worker);
    worker.wake();
    await worker.idle();
    worker.wake();
    await worker.idle();
    expect(d.completeJob).toHaveBeenCalledTimes(1);
  });

  it("a wake while claiming is not lost", async () => {
    const queue: ClaimedJob[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { d } = deps({
      claimJobs: vi.fn(async (_mode, limit) => {
        await gate;
        return queue.splice(0, limit);
      }),
    });
    const worker = createWorker(d);
    workers.push(worker);
    worker.wake();
    queue.push(claimed("late"));
    worker.wake();
    release();
    await worker.idle();
    expect(d.completeJob).toHaveBeenCalledWith(
      "late",
      "t-late",
      "https://storage/out.png",
      null,
    );
  });
});

describe("video jobs", () => {
  const videoRequest = {
    kind: "video",
    startFrameUrl: "https://storage/cards/in-use.png",
    prompt: "animate the start frame",
    motion: "a subtle, slow push-in toward the product",
    durationSec: 8,
    negative: "text, people",
    model: {
      provider: "google",
      model: "veo-3.1-fast-generate-preview",
      aspect: "9:16",
      resolution: "720p",
      guidance: 7.5,
      strength: 0.65,
    },
  };
  const videoJob = (attempt = 1): ClaimedJob => ({
    ...claimed("v", attempt),
    request: videoRequest,
    estimateMicros: 800_000,
  });
  const clip: VideoBytesResult = {
    bytes: new Uint8Array([9, 9]),
    mime: "video/mp4",
    model: "veo-3.1-fast-generate-preview",
    seconds: 8,
  };

  function videoDeps(
    animate: (options: {
      beforeCall?: () => Promise<void>;
    }) => Promise<VideoBytesResult>,
    overrides: Partial<WorkerDeps> = {},
  ) {
    const animateBytes = vi.fn(
      async (
        _input: unknown,
        options: { beforeCall?: () => Promise<void> } = {},
      ) => animate(options),
    );
    const video = { id: "google", animateBytes } as unknown as VideoProvider;
    const made = deps({ videoProvider: () => video, ...overrides });
    return { ...made, animateBytes };
  }

  it("marks the call, records the seconds it rendered, stores the clip, completes", async () => {
    const { d, calls, animateBytes } = videoDeps(async (options) => {
      await options.beforeCall?.();
      return clip;
    });
    await runJob(d, videoJob());
    expect(animateBytes.mock.calls[0][0]).toMatchObject({
      startFrameAssetId: videoRequest.startFrameUrl,
      durationSec: 8,
      negative: "text, people",
    });
    expect(calls).toEqual(["mark", "cost", "store", "complete"]);
    // Veo 3.1 Fast at 720p: $0.10 a second.
    expect(d.recordCost).toHaveBeenCalledWith(
      "v",
      { seconds: 8, resolution: "720p" },
      800_000,
    );
    expect(d.storeAsset).toHaveBeenCalledWith(clip.bytes, "video/mp4", "cards");
  });

  it("a clip whose provider reports its usage is costed from it", async () => {
    const usage = {
      inputTextTokens: 133,
      inputImageTokens: 1100,
      outputTokens: 28960,
      outputTextTokens: 352,
    };
    const { d } = videoDeps(async (options) => {
      await options.beforeCall?.();
      return {
        ...clip,
        model: "gemini-omni-1.1-flash",
        seconds: 5,
        usage,
      };
    });
    await runJob(d, {
      ...videoJob(),
      request: {
        ...videoRequest,
        durationSec: 5,
        model: { ...videoRequest.model, model: "gemini-omni-1.1-flash" },
      },
    });
    // 1,233 in at $1.50, 28,960 video at $17.50 and 352 thinking at $9 per 1M.
    expect(d.recordCost).toHaveBeenCalledWith(
      "v",
      { seconds: 5, resolution: "720p", tokens: usage },
      511_818,
    );
  });

  const usage = {
    inputTextTokens: 133,
    inputImageTokens: 1100,
    outputTokens: 28960,
    outputTextTokens: 352,
  };
  const omni12 = {
    ...videoRequest,
    durationSec: 5,
    model: { ...videoRequest.model, model: "gemini-omni-1.2-flash" },
  };
  // The note a job was completed with (none when it was given none).
  const noteOf = (d: WorkerDeps) =>
    (vi.mocked(d.completeJob).mock.calls[0] as unknown[] | undefined)?.[4];

  it("a clip answered by the model asked records no note", async () => {
    const { d } = videoDeps(async (options) => {
      await options.beforeCall?.();
      return { ...clip, model: "gemini-omni-1.2-flash", seconds: 5, usage };
    });
    await runJob(d, { ...videoJob(), request: omni12 });
    // 1,233 in at $1.50, 28,960 video at $12 and 352 thinking at $9 per 1M.
    expect(d.recordCost).toHaveBeenCalledWith(
      "v",
      { seconds: 5, resolution: "720p", tokens: usage },
      352_538,
    );
    expect(d.completeJob).toHaveBeenCalledTimes(1);
    expect(noteOf(d)).toBeUndefined();
  });

  it("a clip answered by another priced model is costed at that model's prices and records it", async () => {
    const { d } = videoDeps(async (options) => {
      await options.beforeCall?.();
      return { ...clip, model: "gemini-omni-1.1-flash", seconds: 5, usage };
    });
    await runJob(d, { ...videoJob(), request: omni12 });
    // Asked for 1.2, answered by 1.1: costed at 1.1's $17.50 per 1M video.
    expect(d.recordCost).toHaveBeenCalledWith(
      "v",
      {
        seconds: 5,
        resolution: "720p",
        tokens: usage,
        answered: "gemini-omni-1.1-flash",
      },
      511_818,
    );
    expect(d.completeJob).toHaveBeenCalledTimes(1);
    expect(noteOf(d)).toBeUndefined();
  });

  it("a clip answered by a model Kiln has no price for counts at its estimate and says so", async () => {
    const { d } = videoDeps(async (options) => {
      await options.beforeCall?.();
      return { ...clip, model: "gemini-omni-1.3-flash", seconds: 5, usage };
    });
    await runJob(d, { ...videoJob(), request: omni12 });
    // No cost recorded: the job keeps its call mark and counts at its estimate.
    expect(d.recordCost).toHaveBeenCalledWith(
      "v",
      {
        seconds: 5,
        resolution: "720p",
        tokens: usage,
        answered: "gemini-omni-1.3-flash",
      },
      null,
    );
    expect(d.failJob).not.toHaveBeenCalled();
    expect(d.completeJob).toHaveBeenCalledWith(
      "v",
      "t-v",
      "https://storage/out.png",
      null,
      expect.stringContaining(
        "Google answered Gemini Omni 1.2 Flash with gemini-omni-1.3-flash",
      ),
    );
    expect(noteOf(d)).toEqual(expect.stringContaining("estimate"));
  });

  it("a clip answered by a model priced, but not at the clip's resolution, says it has no price at that resolution", async () => {
    // Asked for 1.2 at 1080p, answered by 1.1 with no usage: 1.1 is priced
    // only at 720p, so the clip counts at its estimate.
    const { d } = videoDeps(async (options) => {
      await options.beforeCall?.();
      return { ...clip, model: "gemini-omni-1.1-flash", seconds: 5 };
    });
    await runJob(d, {
      ...videoJob(),
      request: {
        ...omni12,
        model: { ...omni12.model, resolution: "1080p" },
      },
    });
    expect(d.recordCost).toHaveBeenCalledWith(
      "v",
      {
        seconds: 5,
        resolution: "1080p",
        answered: "gemini-omni-1.1-flash",
      },
      null,
    );
    expect(d.completeJob).toHaveBeenCalledTimes(1);
    const note = noteOf(d);
    expect(note).toEqual(
      expect.stringContaining(
        "Google answered Gemini Omni 1.2 Flash with Gemini Omni 1.1 Flash",
      ),
    );
    expect(note).toEqual(expect.stringMatching(/no price at 1080p/));
    expect(note).not.toEqual(expect.stringContaining("no price for"));
  });

  it("a clip answered by a model Kiln does not price at all keeps saying it has no price for it", async () => {
    const { d } = videoDeps(async (options) => {
      await options.beforeCall?.();
      return { ...clip, model: "gemini-omni-1.3-flash", seconds: 5 };
    });
    await runJob(d, {
      ...videoJob(),
      request: {
        ...omni12,
        model: { ...omni12.model, resolution: "1080p" },
      },
    });
    const note = noteOf(d);
    expect(note).toEqual(expect.stringContaining("no price for"));
    expect(note).not.toEqual(expect.stringMatching(/no price at /));
  });

  it("a job still asking for Omni 1.1 Flash is refused before its call, with what Google answers it with", async () => {
    const { googleVideoProvider } = await import("@/providers/google/video");
    const { d } = deps({
      mode: "mock",
      videoProvider: () => googleVideoProvider,
    });
    await runJob(d, {
      ...videoJob(),
      request: {
        ...videoRequest,
        startFrameUrl: "https://stub.local/in-use.png",
        model: { ...videoRequest.model, model: "gemini-omni-1.1-flash" },
      },
    });
    expect(d.markCallStarted).not.toHaveBeenCalled();
    expect(d.recordCost).not.toHaveBeenCalled();
    expect(d.storeAsset).not.toHaveBeenCalled();
    expect(d.completeJob).not.toHaveBeenCalled();
    expect(d.failJob).toHaveBeenCalledWith(
      "v",
      "t-v",
      "Gemini Omni 1.1 Flash was retired on 2026-12-10: Google answers it with Gemini Omni 1.2 Flash — pick that or another video model.",
      { retry: false, mayBeCharged: false },
    );
  });

  it("a render that fails after its call is final: never a second paid render", async () => {
    const { d, animateBytes } = videoDeps(async (options) => {
      await options.beforeCall?.();
      throw new Error("Veo did not finish within 10 minutes");
    });
    await runJob(d, videoJob());
    expect(animateBytes).toHaveBeenCalledTimes(1);
    expect(d.failJob).toHaveBeenCalledWith(
      "v",
      "t-v",
      expect.stringContaining("may have been charged"),
      { retry: false, mayBeCharged: true },
    );
  });

  it("a clip the provider refused (safety filter) counts nothing and is not retried", async () => {
    const { d, animateBytes } = videoDeps(async (options) => {
      await options.beforeCall?.();
      throw Object.assign(
        new Error(
          "Google's safety filter blocked this video (not charged): people.",
        ),
        { name: "VideoRefused", status: 422 },
      );
    });
    await runJob(d, videoJob());
    expect(animateBytes).toHaveBeenCalledTimes(1);
    expect(d.failJob).toHaveBeenCalledWith(
      "v",
      "t-v",
      "Google's safety filter blocked this video (not charged): people.",
      { retry: false, mayBeCharged: false },
    );
  });

  it("a canceled job never starts its render", async () => {
    const render = vi.fn();
    const { d } = videoDeps(
      async (options) => {
        await options.beforeCall?.();
        render();
        return clip;
      },
      { markCallStarted: vi.fn(async () => false) },
    );
    await runJob(d, videoJob());
    expect(render).not.toHaveBeenCalled();
    expect(d.failJob).toHaveBeenCalledWith("v", "t-v", expect.any(String), {
      retry: false,
      mayBeCharged: false,
    });
  });
});

// A queued job runs as whoever queued it, read when it runs: the worker
// hands each claimed job to `asMaker`, which says whether its starter is
// still on the team. One who left has the job ended before anything else,
// at no cost, in both modes.
describe("a job whose starter is no longer on the team", () => {
  const LEFT =
    "Not run: the person who queued it is no longer on the team, so nothing was spent.";
  const flash = {
    provider: "google" as const,
    model: "gemini-3.1-flash-image",
  };

  const runOnce = async (
    mode: "live" | "mock",
    job: ClaimedJob,
    starter: "here" | "left",
  ) => {
    const queue = [job];
    const asMaker = vi.fn(
      async (
        _job: ClaimedJob,
        work: (starter: "here" | "left") => Promise<unknown>,
      ) => work(starter),
    );
    const made = deps({
      mode,
      claimJobs: vi.fn(async (_mode, limit) => queue.splice(0, limit)),
      asMaker: asMaker as unknown as WorkerDeps["asMaker"],
    });
    const worker = createWorker(made.d);
    workers.push(worker);
    worker.wake();
    await worker.idle();
    return { ...made, asMaker };
  };

  it("the worker hands the claimed job itself to run as its starter", async () => {
    const job = { ...claimed("a"), memberId: "m-bob" };
    const { asMaker, d } = await runOnce("live", job, "here");
    expect(asMaker).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a", makerId: "maker", memberId: "m-bob" }),
      expect.any(Function),
    );
    expect(d.completeJob).toHaveBeenCalledTimes(1);
  });

  for (const mode of ["live", "mock"] as const) {
    it(`in ${mode} mode it never reaches the provider, and ends once, unretried, with nothing spent`, async () => {
      const job = {
        ...claimed("a", 1, { next: [flash], switched: [] }),
        memberId: "m-bob",
      };
      const { d, editBytes, calls } = await runOnce(mode, job, "left");
      expect(editBytes).not.toHaveBeenCalled();
      expect(calls).not.toContain("mark");
      expect(d.markCallStarted).not.toHaveBeenCalled();
      expect(d.overCap).not.toHaveBeenCalled();
      expect(d.fallBack).not.toHaveBeenCalled();
      expect(d.completeJob).not.toHaveBeenCalled();
      expect(d.failJob).toHaveBeenCalledTimes(1);
      expect(vi.mocked(d.failJob).mock.calls[0].slice(0, 4)).toEqual([
        "a",
        "t-a",
        LEFT,
        { retry: false, mayBeCharged: false },
      ]);
    });
  }
});

// A job whose starter has no key they can use for its provider when it runs
// is refused before the call: a saved route moves it as any missing key
// does; with nowhere to go it ends unstarted, in words that name no one.
describe("a job with no key in reach when it runs", () => {
  const flash = {
    provider: "google" as const,
    model: "gemini-3.1-flash-image",
  };
  const PERSON_OPENAI =
    "Not run: the person who queued it has no OpenAI key they can use now, so nothing was spent.";
  const PERSON_GOOGLE =
    "Not run: the person who queued it has no Google key they can use now, so nothing was spent.";
  const NO_PERSON =
    "Not run: the studio has no OpenAI key for the whole team it can use now, so nothing was spent.";

  const withKeys = (inReach: ("openai" | "google")[]) =>
    vi.fn((provider: "openai" | "google") => inReach.includes(provider));

  const failedWith = (d: WorkerDeps) =>
    vi.mocked(d.failJob).mock.calls.map((c) => c.slice(0, 4));

  it("with no saved route the provider is not called and the job ends, unretried, saying so", async () => {
    const keyInReach = withKeys([]);
    const { d, editBytes } = deps({ keyInReach } as Partial<WorkerDeps>);
    await runJob(d, { ...claimed("a", 1), memberId: "m-bob" });
    expect(keyInReach).toHaveBeenCalledWith("openai");
    expect(editBytes).not.toHaveBeenCalled();
    expect(d.markCallStarted).not.toHaveBeenCalled();
    expect(failedWith(d)).toEqual([
      ["a", "t-a", PERSON_OPENAI, { retry: false, mayBeCharged: false }],
    ]);
  });

  it("a Google job says Google", async () => {
    const { d } = deps({
      keyInReach: withKeys(["openai"]),
    } as Partial<WorkerDeps>);
    await runJob(d, {
      ...claimed("g", 1),
      memberId: "m-bob",
      request: {
        ...request,
        model: { ...request.model, provider: "google", model: flash.model },
      },
    });
    expect(failedWith(d)).toEqual([
      ["g", "t-g", PERSON_GOOGLE, { retry: false, mayBeCharged: false }],
    ]);
  });

  it("a saved route to a model whose provider has a key moves the job, with today's reason", async () => {
    const { d, editBytes } = deps({
      keyInReach: withKeys(["google"]),
      runnable: (entry) => entry.provider === "google",
    } as Partial<WorkerDeps>);
    await runJob(d, {
      ...claimed("a", 1, { next: [flash], switched: [] }),
      memberId: "m-bob",
    });
    expect(editBytes).not.toHaveBeenCalled();
    expect(d.fallBack).toHaveBeenCalledTimes(1);
    expect(vi.mocked(d.fallBack).mock.calls[0][1]).toEqual({
      to: flash,
      rest: [],
      reason: "OpenAI has no API key",
    });
    expect(d.failJob).not.toHaveBeenCalled();
  });

  it("a job no person queued (a token's) says the studio has no key for the whole team", async () => {
    const { d, editBytes } = deps({
      keyInReach: withKeys([]),
    } as Partial<WorkerDeps>);
    await runJob(d, { ...claimed("a", 1), memberId: null });
    expect(editBytes).not.toHaveBeenCalled();
    expect(failedWith(d)).toEqual([
      ["a", "t-a", NO_PERSON, { retry: false, mayBeCharged: false }],
    ]);
  });

  it("in mock mode nothing checks a key, and the job runs", async () => {
    const keyInReach = withKeys([]);
    const { d, editBytes } = deps({
      mode: "mock",
      keyInReach,
    } as Partial<WorkerDeps>);
    await runJob(d, { ...claimed("a", 1), memberId: "m-bob" });
    expect(keyInReach).not.toHaveBeenCalled();
    expect(editBytes).toHaveBeenCalledTimes(1);
    expect(d.completeJob).toHaveBeenCalledTimes(1);
  });
});

// The call's mark carries the key it goes out on, from the scope the job
// runs in; a mock call goes out on none.
describe("the key a job's call ran on", () => {
  it("a live call is marked with the key in use for its provider", async () => {
    const keyId = vi.fn((provider: "openai" | "google") =>
      provider === "openai" ? "key-bob" : undefined,
    );
    const { d } = deps({ keyId } as Partial<WorkerDeps>);
    await runJob(d, { ...claimed("a"), memberId: "m-bob" });
    expect(d.markCallStarted).toHaveBeenCalledWith("a", "t-a", "key-bob");
  });

  it("a mock call is marked with no key", async () => {
    const keyId = vi.fn(() => "key-bob");
    const { d } = deps({ mode: "mock", keyId } as Partial<WorkerDeps>);
    await runJob(d, { ...claimed("a"), memberId: "m-bob" });
    expect(d.markCallStarted).toHaveBeenCalledWith("a", "t-a", null);
  });
});

describe("setting jobs", () => {
  const settingRequest = {
    kind: "setting",
    prompt:
      "A real photograph of a place, with nothing placed in it but one marker: a hallway.",
    negative: "text, logos, people, any other magenta or pink object",
    model: {
      provider: "openai",
      model: "gpt-image-2",
      aspect: "4:5",
      size: "2k",
      guidance: 7.5,
      strength: 0.65,
    },
    marker: {
      colour: "#ff00ff",
      colourName: "magenta",
      size: { w: 5, h: 3, d: 0.25, unit: "in" },
      shape: "rounded rectangle plaque",
      view: "front",
      camera: "eye",
      distance: null,
      place: "beside a front door",
    },
  };
  const settingJob = (
    id: string,
    attempt = 1,
    route: unknown = null,
  ): ClaimedJob => ({
    ...claimed(id, attempt, route),
    cardId: `setting:etsy.${id}`,
    request: settingRequest,
  });
  const record = (status: SceneMarker["status"]): SceneMarker =>
    ({
      v: 1,
      finder: "colour-1",
      status,
      asked: settingRequest.marker,
      scene: { width: 1600, height: 2000 },
      ...(status === "found"
        ? {
            found: {
              box: { x: 600, y: 700, w: 400, h: 240 },
              corners: {
                tl: [600, 700],
                tr: [999, 700],
                br: [999, 939],
                bl: [600, 939],
              },
              areaPx: 96_000,
              fill: 1,
              maskUrl: "https://storage/masks/m.png",
              pxPerUnit: 80,
              aspect: { asked: 5 / 3, seen: 400 / 240 },
            },
          }
        : {}),
      others: status === "ambiguous" ? 1 : 0,
      checkedAt: "2026-12-12T10:00:00.000Z",
    }) as SceneMarker;
  const usage = {
    inputTextTokens: 240,
    inputImageTokens: 0,
    outputTokens: 4200,
  };
  const answer: EditBytesResult = {
    bytes: new Uint8Array([7, 7, 7]),
    mime: "image/png",
    model: "gpt-image-2",
    usage,
  };

  function settingDeps(
    overrides: Partial<WorkerDeps> = {},
    marker: SceneMarker = record("found"),
  ) {
    const made = deps({
      storeAsset: vi.fn(async (_b: Uint8Array, _m: string, prefix: string) => {
        made.calls.push("store");
        return `https://storage/${prefix}/out.png`;
      }),
      ...overrides,
    });
    const generateBytes = vi.fn(
      async (
        _input: unknown,
        options: EditOptions,
      ): Promise<EditBytesResult> => {
        await options.beforeCall?.();
        made.calls.push("generate");
        return answer;
      },
    );
    const markSetting = vi.fn(async () => {
      made.calls.push("marker");
      return marker;
    });
    const provider = {
      id: "openai",
      editBytes: made.editBytes,
      generateBytes,
    } as unknown as ImageProvider;
    made.d.provider = () => provider;
    (made.d as WorkerDeps & { markSetting?: unknown }).markSetting =
      markSetting;
    return { ...made, generateBytes, markSetting };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("marks the call, records its cost at the answering model's prices, stores it under settings/, finds the marker, then completes with the record and writes no check", async () => {
    const checkTake = vi.fn(async () => null);
    const { d, calls, generateBytes, editBytes, markSetting } = settingDeps({
      checkTake,
    });
    generateBytes.mockImplementationOnce(async (_input, options) => {
      await options.beforeCall?.();
      calls.push("generate");
      return { ...answer, model: "gpt-image-1.5" };
    });
    await runJob(d, settingJob("hero"));
    expect(calls).toEqual([
      "mark",
      "generate",
      "cost",
      "store",
      "marker",
      "complete",
    ]);
    expect(generateBytes).toHaveBeenCalledTimes(1);
    expect(generateBytes.mock.calls[0][0]).toEqual({
      prompt: settingRequest.prompt,
      negative: settingRequest.negative,
      model: settingRequest.model,
      marker: { w: 5, h: 3 },
    });
    expect(generateBytes.mock.calls[0][1]).toMatchObject({
      timeoutMs: 180_000,
    });
    expect(editBytes).not.toHaveBeenCalled();
    expect(d.recordCost).toHaveBeenCalledWith(
      "hero",
      usage,
      toMicros(
        costFromUsage({ provider: "openai", model: "gpt-image-1.5" }, usage) ??
          0,
      ),
    );
    expect(d.storeAsset).toHaveBeenCalledWith(
      answer.bytes,
      "image/png",
      "settings",
    );
    expect(markSetting).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "setting",
        marker: settingRequest.marker,
      }),
      {
        url: "https://storage/settings/out.png",
        bytes: answer.bytes,
        mime: "image/png",
      },
    );
    expect(d.completeJob).toHaveBeenCalledTimes(1);
    expect(vi.mocked(d.completeJob).mock.calls[0]).toEqual([
      "hero",
      "t-hero",
      "https://storage/settings/out.png",
      null,
      undefined,
      record("found"),
    ]);
    expect(d.failJob).not.toHaveBeenCalled();
  });

  it("never runs the take check or the look on a setting", async () => {
    const checkTake = vi.fn(async () => null);
    const lookAtScene = vi.fn();
    const { d } = settingDeps({
      checkTake,
      lookAtScene,
    } as Partial<WorkerDeps>);
    await runJob(d, {
      ...settingJob("hero"),
      request: {
        ...settingRequest,
        look: { provider: "openai", model: "gpt-6.1-sol" },
      },
    });
    expect(checkTake).not.toHaveBeenCalled();
    expect(lookAtScene).not.toHaveBeenCalled();
    expect(d.completeJob).toHaveBeenCalledTimes(1);
  });

  it("a missing, ambiguous or cut-off marker still completes the job as done, and nothing is queued again", async () => {
    for (const status of ["missing", "ambiguous", "cut-off"] as const) {
      const { d } = settingDeps({}, record(status));
      await runJob(d, settingJob("hero"));
      expect(d.failJob).not.toHaveBeenCalled();
      expect(d.fallBack).not.toHaveBeenCalled();
      expect(vi.mocked(d.completeJob).mock.calls).toEqual([
        [
          "hero",
          "t-hero",
          "https://storage/settings/out.png",
          null,
          undefined,
          record(status),
        ],
      ]);
    }
  });

  it("a marker step that throws or stalls lands the setting unchecked, never failed", async () => {
    const thrown = settingDeps();
    thrown.markSetting.mockRejectedValueOnce(new Error("finder crashed"));
    await runJob(thrown.d, settingJob("a"));
    expect(thrown.d.failJob).not.toHaveBeenCalled();
    const landed = vi.mocked(thrown.d.completeJob).mock.calls[0];
    expect(landed.slice(0, 5)).toEqual([
      "a",
      "t-a",
      "https://storage/settings/out.png",
      null,
      undefined,
    ]);
    expect(landed[5]).toMatchObject({
      status: "unchecked",
      why: "error",
      asked: settingRequest.marker,
    });

    // No marker step at all reads the same.
    const none = settingDeps();
    (none.d as WorkerDeps & { markSetting?: unknown }).markSetting = undefined;
    await runJob(none.d, settingJob("b"));
    expect(none.d.failJob).not.toHaveBeenCalled();
    expect(vi.mocked(none.d.completeJob).mock.calls[0][5]).toMatchObject({
      status: "unchecked",
      why: "error",
    });
  });

  it("a setting landed unchecked keeps its image's size, read from its header; 0 x 0 only when that cannot be read", async () => {
    // A PNG's signature and IHDR: 1536 x 1024, no pixels needed.
    const header = new Uint8Array(24);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    header.set([0x49, 0x48, 0x44, 0x52], 12);
    new DataView(header.buffer).setUint32(16, 1536);
    new DataView(header.buffer).setUint32(20, 1024);
    const sized = settingDeps();
    sized.generateBytes.mockResolvedValueOnce({ ...answer, bytes: header });
    sized.markSetting.mockRejectedValueOnce(new Error("finder crashed"));
    await runJob(sized.d, settingJob("a"));
    expect(vi.mocked(sized.d.completeJob).mock.calls[0][5]).toMatchObject({
      status: "unchecked",
      why: "error",
      scene: { width: 1536, height: 1024 },
    });

    // Bytes with no header Kiln reads: the size stays unknown.
    const unread = settingDeps();
    unread.markSetting.mockRejectedValueOnce(new Error("finder crashed"));
    await runJob(unread.d, settingJob("b"));
    expect(vi.mocked(unread.d.completeJob).mock.calls[0][5]).toMatchObject({
      status: "unchecked",
      scene: { width: 0, height: 0 },
    });
  });

  it("storage is retried in-process, never the paid call", async () => {
    let tries = 0;
    const { d, generateBytes } = settingDeps({
      storeAsset: vi.fn(async () => {
        tries++;
        if (tries < 3) throw new Error("S3 hiccup");
        return "https://storage/settings/out.png";
      }),
    });
    await runJob(d, settingJob("a"));
    expect(generateBytes).toHaveBeenCalledTimes(1);
    expect(d.storeAsset).toHaveBeenCalledTimes(3);
    expect(d.completeJob).toHaveBeenCalledTimes(1);

    const down = settingDeps({
      storeAsset: vi.fn(async () => {
        throw new Error("S3 down");
      }),
    });
    await runJob(down.d, settingJob("b"));
    expect(down.generateBytes).toHaveBeenCalledTimes(1);
    expect(down.d.recordCost).toHaveBeenCalled();
    expect(down.markSetting).not.toHaveBeenCalled();
    expect(down.d.failJob).toHaveBeenCalledWith("b", "t-b", "S3 down", {
      retry: false,
      mayBeCharged: true,
    });
  });

  it("an answered failure is retried once; a call with no answer is final, never retried", async () => {
    const busy = Object.assign(new Error("busy"), { status: 503 });
    const first = settingDeps();
    first.generateBytes.mockImplementationOnce(answering(busy));
    await runJob(first.d, settingJob("a", 1));
    expect(first.d.failJob).toHaveBeenCalledWith("a", "t-a", "busy", {
      retry: true,
      mayBeCharged: false,
    });

    const second = settingDeps();
    second.generateBytes.mockImplementationOnce(answering(busy));
    await runJob(second.d, settingJob("a", 2));
    expect(second.d.failJob).toHaveBeenCalledWith("a", "t-a", "busy", {
      retry: false,
      mayBeCharged: false,
    });

    const silent = settingDeps();
    silent.generateBytes.mockImplementationOnce(
      answering(new Error("Request timed out.")),
    );
    await runJob(silent.d, settingJob("a", 1));
    expect(silent.d.failJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      expect.stringContaining("may have been charged"),
      { retry: false, mayBeCharged: true },
    );
    expect(silent.d.completeJob).not.toHaveBeenCalled();

    // A paid answer without an image keeps its cost and fails for good.
    const empty = settingDeps();
    empty.generateBytes.mockImplementationOnce(async (_input, options) => {
      await options.beforeCall?.();
      return { ...answer, bytes: null };
    });
    await runJob(empty.d, settingJob("a", 1));
    expect(empty.d.recordCost).toHaveBeenCalled();
    expect(empty.d.failJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      "The provider returned no image.",
      { retry: false, mayBeCharged: true },
    );
  });

  it("an answered failure another model may fix moves the setting down its route, as a scene", async () => {
    const flash = {
      provider: "google" as const,
      model: "gemini-3.1-flash-image",
    };
    const { d, generateBytes } = settingDeps();
    generateBytes.mockImplementationOnce(
      answering(Object.assign(new Error("busy"), { status: 503 })),
    );
    await runJob(d, settingJob("a", 1, { next: [flash], switched: [] }));
    expect(d.fallBack).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a", cardId: "setting:etsy.a" }),
      { to: flash, rest: [], reason: "OpenAI answered 503" },
      d.runnable,
    );
    expect(d.failJob).not.toHaveBeenCalled();

    const silent = settingDeps();
    silent.generateBytes.mockImplementationOnce(
      answering(new Error("Request timed out.")),
    );
    await runJob(silent.d, settingJob("b", 1, { next: [flash], switched: [] }));
    expect(silent.d.fallBack).not.toHaveBeenCalled();
  });

  it("no key in reach: refused before the call, in the queue's words", async () => {
    const keyInReach = vi.fn(() => false);
    const { d, generateBytes } = settingDeps({
      keyInReach,
    } as Partial<WorkerDeps>);
    await runJob(d, { ...settingJob("a", 1), memberId: "m-bob" });
    expect(keyInReach).toHaveBeenCalledWith("openai");
    expect(generateBytes).not.toHaveBeenCalled();
    expect(d.markCallStarted).not.toHaveBeenCalled();
    expect(vi.mocked(d.failJob).mock.calls.map((c) => c.slice(0, 4))).toEqual([
      [
        "a",
        "t-a",
        "Not run: the person who queued it has no OpenAI key they can use now, so nothing was spent.",
        { retry: false, mayBeCharged: false },
      ],
    ]);
  });

  it("a lost lease before the call spends nothing", async () => {
    const { d, calls, generateBytes } = settingDeps({
      markCallStarted: vi.fn(async () => false),
    });
    await runJob(d, settingJob("a", 1));
    expect(calls).not.toContain("generate");
    expect(generateBytes).toHaveBeenCalledTimes(1);
    expect(d.recordCost).not.toHaveBeenCalled();
    expect(d.storeAsset).not.toHaveBeenCalled();
    expect(d.failJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      expect.stringContaining("nothing was spent"),
      { retry: false, mayBeCharged: false },
    );

    const capped = settingDeps({ overCap: vi.fn(async () => true) });
    await runJob(capped.d, settingJob("b", 1));
    expect(capped.generateBytes).not.toHaveBeenCalled();
    expect(capped.d.failJob).toHaveBeenCalledWith(
      "b",
      "t-b",
      "This month's spending cap was reached.",
      { retry: false, mayBeCharged: false },
    );
  });

  it("a provider without a text-to-image queue call is refused before any call", async () => {
    const { d, editBytes } = settingDeps();
    const bare = { id: "openai", editBytes } as unknown as ImageProvider;
    d.provider = () => bare;
    await runJob(d, settingJob("a", 1));
    expect(editBytes).not.toHaveBeenCalled();
    expect(d.markCallStarted).not.toHaveBeenCalled();
    expect(d.completeJob).not.toHaveBeenCalled();
    // Refused as a queued edit is on a provider without one.
    expect(d.failJob).toHaveBeenCalledWith(
      "a",
      "t-a",
      expect.stringMatching(/^openai cannot /),
      expect.objectContaining({ mayBeCharged: false }),
    );
  });
});
