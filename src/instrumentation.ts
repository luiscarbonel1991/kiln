// Runs once per server process (Next.js instrumentation). Starts the
// background generation worker in the Node runtime — not in the edge runtime,
// not during `next build` — without awaiting it, so the server is ready at once. The
// worker resumes jobs left by a previous process (expired leases) on its sweep.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { ensureGenerationWorker } = await import("@/server/generation-queue");
  ensureGenerationWorker();
  // The cut-out loop, beside it: free and local, a queue of its own.
  const { ensureCutoutWorker } = await import("@/server/cutout-worker");
  ensureCutoutWorker();
  // And the loop that lays photos on the settings that asked for it.
  const { ensureMountWorker } = await import("@/server/mount-worker");
  ensureMountWorker();
}
