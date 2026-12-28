import { CutoutCancelled } from "@/server/cutout/child-runner";

// A cut-out and a mount Kiln makes by itself take turns in this process:
// together they hold more memory than Kiln asks for. Only the two loops ask
// for a turn; a mount someone starts by hand never does, since a person is
// waiting for it.
//
// Mounts go first, so a queue of cut-outs never starves one: a cut-out is let
// in once a look at the queue of mounts that began after it asked has found
// none to run, or once MOUNTS_AHEAD of them have started since it asked, so a
// queue of mounts never starves it either. With no mount loop to look, it goes
// straight in.

const ENDING = "the server is stopping";

// A count and not a time: the two never overlap, however long a mount takes.
const MOUNTS_AHEAD = 4;

// The mount loop's turn: called to give it back, saying whether anything is
// left to mount.
export interface MountTurn {
  (left: "none" | "more"): void;
  // A mount begins in this turn. A claim that finds nothing, or a row given
  // back, is not one.
  started(): void;
}

interface Waiting {
  // The mounts started since it asked.
  ahead: number;
  letIn(): void;
  refuse(): void;
}

// On globalThis, as the cut-out's slot is: the two loops may run different
// copies of this module.
interface Turns {
  holder: "cutout" | "mount" | null;
  // The cut-outs that asked, in order.
  waiting: Waiting[];
  // The server is on its way out: no cut-out starts any more.
  ending: boolean;
  mountAsked: (() => void) | null;
  cutoutDone: (() => void) | null;
}

const globalForTurns = globalThis as unknown as { kilnLocalTurns?: Turns };

function theTurns(): Turns {
  globalForTurns.kilnLocalTurns ??= {
    holder: null,
    waiting: [],
    ending: false,
    mountAsked: null,
    cutoutDone: null,
  };
  return globalForTurns.kilnLocalTurns;
}

function letIn(turns: Turns, next: Waiting | undefined): void {
  if (!next || turns.holder) return;
  turns.waiting = turns.waiting.filter((one) => one !== next);
  turns.holder = "cutout";
  next.letIn();
}

// The mount loop's turn, taken before it claims; null while a cut-out or
// another mount has it. Given back saying "none", it lets in a cut-out that was
// waiting before this look began; saying "more", only one that has let its
// mounts go ahead.
export function mountTurn(): MountTurn | null {
  const turns = theTurns();
  if (turns.holder) return null;
  turns.holder = "mount";
  const before = [...turns.waiting];
  let held = true;
  let counted = false;
  const letGo = (left: "none" | "more") => {
    if (!held) return;
    held = false;
    turns.holder = null;
    const [oldest] = turns.waiting;
    if (!turns.mountAsked || oldest?.ahead >= MOUNTS_AHEAD) {
      letIn(turns, oldest);
    } else if (left === "none") {
      letIn(
        turns,
        turns.waiting.find((one) => before.includes(one)),
      );
    }
  };
  // Counted as it begins and not as it ends: a cut-out may ask while its row
  // is being claimed.
  const started = () => {
    if (!held || counted) return;
    counted = true;
    for (const one of turns.waiting) one.ahead++;
  };
  return Object.assign(letGo, { started });
}

// A cut-out's turn, asked for right before its memory-heavy part; what it
// resolves to gives the turn back. Rejects if it is told to stop first, and as
// a cancelled cut-out once the server is on its way out.
export function cutoutTurn(signal?: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const turns = theTurns();
    if (turns.ending) {
      reject(new CutoutCancelled(ENDING));
      return;
    }
    const giveUp = () => {
      turns.waiting = turns.waiting.filter((one) => one !== mine);
      reject(signal?.reason);
    };
    const mine: Waiting = {
      ahead: 0,
      letIn: () => {
        signal?.removeEventListener("abort", giveUp);
        let held = true;
        resolve(() => {
          if (!held) return;
          held = false;
          turns.holder = null;
          if (turns.cutoutDone) turns.cutoutDone();
          else letIn(turns, turns.waiting[0]);
        });
      },
      refuse: () => {
        signal?.removeEventListener("abort", giveUp);
        reject(new CutoutCancelled(ENDING));
      },
    };
    signal?.addEventListener("abort", giveUp, { once: true });
    turns.waiting.push(mine);
    if (turns.mountAsked) turns.mountAsked();
    else letIn(turns, turns.waiting[0]);
  });
}

// The server is on its way out: no cut-out that waits is let in, nor one that
// asks from now on. A loop that stops for a reload never calls it.
export function refuseCutouts(): void {
  const turns = theTurns();
  turns.ending = true;
  for (const one of turns.waiting.splice(0)) one.refuse();
}

// The mount loop of this moment: told that a cut-out asks it to look at its
// queue, and that one has let go.
export function onMountAsked(fn: () => void): void {
  theTurns().mountAsked = fn;
}

export function onCutoutDone(fn: () => void): void {
  theTurns().cutoutDone = fn;
}
