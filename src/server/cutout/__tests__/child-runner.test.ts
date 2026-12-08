import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AREA,
  alive,
  CHILD_ENV,
  type CutoutRunner,
  childEnvKeys,
  childEvents,
  childReport,
  endChildren,
  PHOTO_BYTES,
  picture,
  runnerModule,
  type StandIn,
  standIn,
  started,
  until,
  workDir,
} from "@/server/cutout/__tests__/stand-ins/harness";

// The runner that starts the cut-out process, on stand-ins for that process:
// no model, no runtime, nothing of the database. Each stand-in is one way a
// cut-out process can end.
const { CutoutFailure } = await import("@/server/cutout/segmenter");

let work = workDir();
const logged: [message: string, error?: unknown][] = [];

async function runnerOn(entry: string, graceMs?: number) {
  const { createCutoutRunner } = await runnerModule();
  return createCutoutRunner({
    entry,
    graceMs,
    log: (message, error) => {
      logged.push([message, error]);
    },
  });
}
const runnerOf = (name: StandIn, graceMs?: number) =>
  runnerOn(standIn(name), graceMs);

const request = (rgb = picture(200, 40, 20), signal?: AbortSignal) => ({
  modelPath: work.modelPath,
  rgb,
  signal,
});

const failureOf = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: unknown) => error,
  );

const noChildAlive = (runner: CutoutRunner) => !runner.alive();

// Everything the runner logged, an error's own words included.
const saidInLog = () =>
  logged
    .map(([message, error]) =>
      error instanceof Error
        ? `${message} ${error.message} ${String(error.cause ?? "")}`
        : `${message} ${JSON.stringify(error ?? "")}`,
    )
    .join("\n");

// What the test process would die of, were a stream's error left unhandled.
const unhandled: unknown[] = [];
const onUnhandled = (error: unknown) => {
  unhandled.push(error);
};

beforeEach(() => {
  work = workDir();
  logged.length = 0;
  unhandled.length = 0;
  process.on("uncaughtException", onUnhandled);
  process.on("unhandledRejection", onUnhandled);
});

afterEach(() => {
  process.off("uncaughtException", onUnhandled);
  process.off("unhandledRejection", onUnhandled);
  // Whatever a failed case left is ended; a passing case left nothing.
  const left = endChildren(work.dir);
  work.remove();
  vi.unstubAllEnvs();
  expect(left).toEqual([]);
});

describe("the runner of the cut-out process", () => {
  it("the child's environment is PATH, NODE_ENV, TMPDIR and LANG at most, while the server's holds a database address, the secret key and a provider key", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://kiln:not-a-password@localhost:5444/kiln_test",
    );
    vi.stubEnv("BETTER_AUTH_SECRET", "not-a-real-auth-secret");
    vi.stubEnv("OPENAI_API_KEY", "sk-test-not-a-key");
    vi.stubEnv("GOOGLE_API_KEY", "test-not-a-key");
    vi.stubEnv("NODE_OPTIONS", "--max-old-space-size=4096");
    expect(process.env.KILN_SECRET_KEY).toBeTruthy();

    const runner = await runnerOf("reports-env");
    await runner.run(request());
    const report = childReport(work.dir);

    const keys = childEnvKeys(report.env);
    expect(keys.filter((key) => !CHILD_ENV.includes(key))).toEqual([]);
    expect(keys).toContain("PATH");
    const said = JSON.stringify(report);
    for (const secret of [
      "not-a-password",
      "not-a-real-auth-secret",
      "sk-test-not-a-key",
      "test-not-a-key",
      process.env.KILN_SECRET_KEY ?? "",
      "max-old-space-size",
    ]) {
      expect(said).not.toContain(secret);
    }
    // Nor the flags the server's own process was started with: the one
    // flag it has is the runner's own, which keeps Node from warning about
    // a typeless package on every start.
    expect(report.execArgv).toEqual([
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    ]);
  });

  it("the environment is made from a list of four names, never copied whole", async () => {
    const { CHILD_ENV_KEYS, childEnv } = await runnerModule();
    expect([...CHILD_ENV_KEYS].sort()).toEqual([...CHILD_ENV].sort());
    expect(
      childEnv({
        PATH: "/usr/bin",
        LANG: "en_US.UTF-8",
        DATABASE_URL: "postgresql://x",
        KILN_SECRET_KEY: "k",
        NODE_OPTIONS: "--inspect",
        OPENAI_API_KEY: "sk",
        TMPDIR: undefined,
      }),
    ).toEqual({ PATH: "/usr/bin", LANG: "en_US.UTF-8" });
  });

  it("its argv is the model's path and its input the photo's bytes, nothing else", async () => {
    const runner = await runnerOf("reports-env");
    const rgb = picture(200, 40, 20);
    rgb.set([1, 2, 3], 0);
    await runner.run(request(rgb));
    const report = childReport(work.dir);

    expect(report.argv).toEqual([work.modelPath]);
    expect(report.bytes).toBe(PHOTO_BYTES);
    expect(report.sha256).toBe(createHash("sha256").update(rgb).digest("hex"));
  });

  it("a whole answer comes back as 1,048,576 bytes with the child's peak memory", async () => {
    const runner = await runnerOf("answers");
    const rgb = picture(200, 40, 20);
    rgb.set([7, 0, 0], 0);
    const { mask, peakRssKb, seconds } = await runner.run(request(rgb));

    expect(mask).toBeInstanceOf(Uint8Array);
    expect(mask).toHaveLength(AREA);
    // The stand-in answers each pixel's red: the photo's bytes reached it,
    // and its bytes came back.
    expect(mask[0]).toBe(7);
    expect(new Set(mask.subarray(1))).toEqual(new Set([200]));
    expect(peakRssKb).toBe(8_388_608);
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThan(5);
  });

  it("once a cut-out has answered, its process is gone", async () => {
    const runner = await runnerOf("answers");
    await runner.run(request());

    const children = started(work.dir);
    expect(children).toHaveLength(1);
    expect(children[0].pid).not.toBe(process.pid);
    expect(alive(children[0].pid)).toBe(false);
    expect(noChildAlive(runner)).toBe(true);
  });

  it("two cut-outs asked together never run at the same time", async () => {
    const runner = await runnerOf("records");
    const both = await Promise.all([
      runner.run(request()),
      runner.run(request()),
    ]);
    expect(both.map((answer) => answer.mask.length)).toEqual([AREA, AREA]);

    const events = childEvents(work.dir);
    expect(events.map((event) => event.event)).toEqual([
      "start",
      "end",
      "start",
      "end",
    ]);
    expect(events[0].pid).toBe(events[1].pid);
    expect(events[2].pid).not.toBe(events[0].pid);
  });

  it("two runners in one process share the one slot", async () => {
    // As after a code reload: a runner made by the old code, one by the new.
    const [before, after] = [
      await runnerOf("answers-slowly"),
      await runnerOf("records"),
    ];
    const first = before.run(request());
    expect(await until(() => started(work.dir).length === 1)).toBe(true);
    const second = after.run(request());
    await Promise.all([first, second]);

    const events = childEvents(work.dir);
    expect(events.map((event) => event.event)).toEqual([
      "start",
      "end",
      "start",
      "end",
    ]);
  });

  const ENDINGS: [title: string, name: StandIn, code: string][] = [
    ["a non-zero exit is a crash", "exits-1", "crashed"],
    ["an exit with no answer is a crash", "exits-0-silent", "crashed"],
    ["an answer of another size is a crash", "short-answer", "crashed"],
    [
      "an answer that is not the expected line is a crash",
      "garbage",
      "crashed",
    ],
    [
      "a child that says the runtime would not load is a machine that cannot run it",
      "says-runtime",
      "runtime",
    ],
    [
      "a child that says it could not allocate is out of memory",
      "says-memory",
      "memory",
    ],
    ["a SIGKILL nobody here sent is out of memory", "kills-itself", "memory"],
    ["the heap's out-of-memory abort is out of memory", "heap-abort", "memory"],
    [
      "an abort that says nothing of the heap is a crash",
      "aborts-quietly",
      "crashed",
    ],
    ["any other signal nobody here sent is a crash", "terms-itself", "crashed"],
  ];

  for (const [title, name, code] of ENDINGS) {
    it(title, async () => {
      const runner = await runnerOf(name);
      const failed = await failureOf(runner.run(request()));
      expect(failed).toBeInstanceOf(CutoutFailure);
      expect(failed).toMatchObject({ code });
      // It did start, and nothing of it is left.
      const children = started(work.dir);
      expect(children).toHaveLength(1);
      expect(alive(children[0].pid)).toBe(false);
      expect(noChildAlive(runner)).toBe(true);
    });
  }

  it("an entry file that is not there is a machine that cannot run it, and nothing starts", async () => {
    const runner = await runnerOn(`${work.dir}/no-such-entry.mjs`);
    const failed = await failureOf(runner.run(request()));
    expect(failed).toBeInstanceOf(CutoutFailure);
    expect(failed).toMatchObject({ code: "runtime" });
    expect(started(work.dir)).toEqual([]);
    // Whoever runs this Kiln is told which file was missing.
    expect(saidInLog()).toContain("no-such-entry.mjs");
  });

  it("a child that ends before it reads its photo fails that cut-out and nothing else", async () => {
    const runner = await runnerOf("ignores-stdin");
    const failed = await failureOf(runner.run(request()));
    expect(failed).toBeInstanceOf(CutoutFailure);
    expect(failed).toMatchObject({ code: "crashed" });

    // The write to its closed pipe was the runner's to handle: this process
    // is still here, and the next cut-out starts as any other.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(unhandled).toEqual([]);
    expect(await failureOf(runner.run(request()))).toMatchObject({
      code: "crashed",
    });
    expect(started(work.dir)).toHaveLength(2);
    expect(unhandled).toEqual([]);
  });

  it("after a child died, the next cut-out starts a new one", async () => {
    const runner = await runnerOf("kills-itself");
    for (let i = 0; i < 2; i++) {
      expect(await failureOf(runner.run(request()))).toMatchObject({
        code: "memory",
      });
    }
    expect(new Set(started(work.dir).map((child) => child.pid)).size).toBe(2);
  });

  it("a child told to stop is killed and is no failure", async () => {
    const { CutoutCancelled } = await runnerModule();
    const runner = await runnerOf("never-answers");
    const limit = new AbortController();
    const first = failureOf(runner.run(request(undefined, limit.signal)));
    expect(await until(() => started(work.dir).length === 1)).toBe(true);
    const [child] = started(work.dir);
    expect(alive(child.pid)).toBe(true);
    expect(Boolean(runner.alive())).toBe(true);

    const at = Date.now();
    limit.abort();
    const ended = await first;
    // The run settles once the child is gone, and that is at once: nobody
    // waits for it to finish by itself.
    expect(alive(child.pid)).toBe(false);
    expect(Date.now() - at).toBeLessThan(2_000);
    // The server sent that SIGKILL: it is not the machine running out of
    // memory, and not a failure at all.
    expect(ended).toBeInstanceOf(CutoutCancelled);
    expect(ended).not.toBeInstanceOf(CutoutFailure);

    // The slot is free.
    const next = new AbortController();
    const second = failureOf(runner.run(request(undefined, next.signal)));
    expect(await until(() => started(work.dir).length === 2)).toBe(true);
    next.abort();
    expect(await second).toBeInstanceOf(CutoutCancelled);
    expect(noChildAlive(runner)).toBe(true);
  });

  it("one told to stop while it waits for the slot never starts", async () => {
    const { CutoutCancelled } = await runnerModule();
    const runner = await runnerOf("answers-slowly");
    const first = runner.run(request());
    expect(await until(() => started(work.dir).length === 1)).toBe(true);

    const waiting = new AbortController();
    const second = failureOf(runner.run(request(undefined, waiting.signal)));
    waiting.abort();
    expect(await second).toBeInstanceOf(CutoutCancelled);
    await first;

    // Nor one that was called off before it was asked for.
    const off = new AbortController();
    off.abort();
    expect(
      await failureOf(runner.run(request(undefined, off.signal))),
    ).toBeInstanceOf(CutoutCancelled);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(started(work.dir)).toHaveLength(1);
  });

  it("a child that answered and stays is killed after the grace, and its mask counts", async () => {
    const runner = await runnerOf("lingers", 200);
    const at = Date.now();
    const { mask } = await runner.run(request());
    expect(mask).toHaveLength(AREA);
    expect(new Set(mask)).toEqual(new Set([200]));
    // Not before the grace, and not long after it.
    expect(Date.now() - at).toBeGreaterThanOrEqual(200);
    expect(Date.now() - at).toBeLessThan(3_000);
    expect(started(work.dir).every((child) => !alive(child.pid))).toBe(true);
  });

  it("when the server stops, the running child is killed and its cut-out is neither failed nor finished", async () => {
    const { CutoutCancelled, stopCutoutChildren } = await runnerModule();
    const runner = await runnerOf("never-answers");
    const running = failureOf(runner.run(request()));
    expect(await until(() => started(work.dir).length === 1)).toBe(true);
    const [child] = started(work.dir);

    stopCutoutChildren();
    const ended = await running;
    expect(ended).toBeInstanceOf(CutoutCancelled);
    expect(ended).not.toBeInstanceOf(CutoutFailure);
    expect(alive(child.pid)).toBe(false);
  });

  it("a failed cut-out's log carries what the child printed, and the answer never does", async () => {
    const runner = await runnerOf("heap-abort");
    await failureOf(runner.run(request()));
    expect(saidInLog()).toContain("JavaScript heap out of memory");

    logged.length = 0;
    const fine = await runnerOf("reports-env");
    await fine.run(request());
    // What a child that worked wrote to stderr is nobody's business.
    expect(saidInLog()).not.toContain("sha256");
  });
});
