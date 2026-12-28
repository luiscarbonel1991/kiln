"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { FrameRef } from "@/lib/frame-ref";
import { enqueueSetting } from "@/server/generation-queue";
import { QueueRefusal } from "@/server/generation-repository";
import { makerAction } from "@/server/guarded";
import { ensureMountWorker } from "@/server/mount-worker";
import { recheckSetting, SettingRefusal } from "@/server/setting-repository";

// A frame's setting (the place alone, with a marker where the product goes)
// and a free second look at its marker. Server Functions are POST-reachable:
// Zod is the trust boundary. The client names only a project and a frame;
// the queue builds and prices the setting from the saved plan and product,
// so nothing paid for comes from the client.

const Make = FrameRef.extend({
  // The price the maker was shown; the server refuses a higher one.
  shownMaxMicros: z.number().int().min(0),
  // What the page showed of the frame: whether Kiln mounts the setting, and
  // when its latest one ended. The server refuses a page gone stale.
  mounts: z.boolean(),
  ended: z.iso.datetime().nullable(),
}).strict();

export const makeSettingAction = makerAction(
  async (
    maker,
    input: unknown,
  ): Promise<{ queued: number } | { error: string; planChanged?: true }> => {
    const parsed = Make.parse(input);
    try {
      const result = await enqueueSetting(maker, parsed);
      refresh();
      return { queued: result.queued };
    } catch (error) {
      if (!(error instanceof QueueRefusal)) throw error;
      // The page showed the frame as it was: the board catches up. With its
      // dial turned, the button that was pressed may be gone.
      const turned = error.reason === "dial-turned";
      if (turned || error.reason === "setting-ended") refresh();
      return {
        error: error.message,
        ...(turned ? { planChanged: true as const } : {}),
      };
    }
  },
);

export const lookAgainSettingAction = makerAction(
  async (maker, input: unknown): Promise<{ ok: true } | { error: string }> => {
    const { projectId, destinationId, slotKey } = FrameRef.parse(input);
    try {
      await recheckSetting(maker, projectId, { destinationId, slotKey });
      // A marker found now may leave a mount waiting.
      ensureMountWorker()?.wake();
      refresh();
      return { ok: true };
    } catch (error) {
      if (error instanceof SettingRefusal) return { error: error.message };
      throw error;
    }
  },
);
