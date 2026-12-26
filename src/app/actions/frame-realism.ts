"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { Realism, SlotRefusal } from "@/domain/plan";
import { FrameRef } from "@/lib/frame-ref";
import { setFrameRealism } from "@/server/frame-realism";
import { makerAction } from "@/server/guarded";

// Set a frame to Composed or Generated, or the whole project from it, free.
// Server Functions are POST-reachable: Zod is the trust boundary, and the
// write is scoped to the current maker by the repository.

const Turn = FrameRef.extend({
  realism: Realism,
  everywhere: z.boolean(),
}).strict();

export const setFrameRealismAction = makerAction(
  async (maker, input: unknown): Promise<{ error: string } | undefined> => {
    const turn = Turn.parse(input);
    try {
      await setFrameRealism(maker, turn);
    } catch (error) {
      if (error instanceof SlotRefusal) return { error: error.message };
      throw error;
    }
    refresh();
  },
);
