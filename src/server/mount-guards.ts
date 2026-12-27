// The places a mount takes. Each holds up to three ImageMagick children for a
// few seconds: one mount at a time per studio, two at a time on this server.
// They hold no data. On globalThis, as the cut-out's slot is: the server's
// start (instrumentation) evaluates its own copy of the modules, and two
// counts would let Kiln's own mount and a click pass each other.
const SERVER_MOUNTS = 2;

interface Guards {
  makers: Set<string>;
  // Who waits for a place: the mount loop of this moment.
  onFree: (() => void) | null;
}

const globalForGuards = globalThis as unknown as { kilnMountGuards?: Guards };

function theGuards(): Guards {
  globalForGuards.kilnMountGuards ??= { makers: new Set(), onFree: null };
  return globalForGuards.kilnMountGuards;
}

// Takes a place at once, or says which one is taken: the studio's own, or
// both of the server's. What it returns gives the place back, once.
export function takeMountGuard(
  makerId: string,
): (() => void) | "studio" | "server" {
  const guards = theGuards();
  if (guards.makers.has(makerId)) return "studio";
  if (serverFull()) return "server";
  guards.makers.add(makerId);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    guards.makers.delete(makerId);
    guards.onFree?.();
  };
}

export const mountingMakers = (): string[] => [...theGuards().makers];

export const serverFull = (): boolean =>
  theGuards().makers.size >= SERVER_MOUNTS;

// Tells one listener, the last to ask, each time a place comes free.
export function onMountGuardFree(fn: () => void): void {
  theGuards().onFree = fn;
}
