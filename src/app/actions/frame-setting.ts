"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { enqueueSetting } from "@/server/generation-queue";
import { QueueRefusal } from "@/server/generation-repository";
import { makerAction } from "@/server/guarded";
import { recheckSetting, SettingRefusal } from "@/server/setting-repository";

// A frame's setting (the place alone, with a marker where the product goes)
// and a free second look at its marker. Server Functions are POST-reachable:
// Zod is the trust boundary. The client names only a project and a frame;
// the queue builds and prices the setting from the saved plan and product,
// so nothing paid for comes from the client.

const Frame = z
  .object({
    projectId: z.string().min(1),
    // Destination ids carry no dot (a card id is "<destination>.<slot>").
    destinationId: z
      .string()
      .min(1)
      .max(64)
      .refine((id) => !id.includes("."), "a destination id has no dot"),
    slotKey: z.string().min(1).max(64),
  })
  .strict();

const Make = Frame.extend({
  // The price the maker was shown; the server refuses a higher one.
  shownMaxMicros: z.number().int().min(0),
}).strict();

export const makeSettingAction = makerAction(
  async (
    maker,
    input: unknown,
  ): Promise<{ queued: number } | { error: string }> => {
    const parsed = Make.parse(input);
    try {
      const result = await enqueueSetting(maker, parsed);
      refresh();
      return { queued: result.queued };
    } catch (error) {
      if (error instanceof QueueRefusal) return { error: error.message };
      throw error;
    }
  },
);

export const lookAgainSettingAction = makerAction(
  async (maker, input: unknown): Promise<{ ok: true } | { error: string }> => {
    const { projectId, destinationId, slotKey } = Frame.parse(input);
    try {
      await recheckSetting(maker, projectId, { destinationId, slotKey });
      refresh();
      return { ok: true };
    } catch (error) {
      if (error instanceof SettingRefusal) return { error: error.message };
      throw error;
    }
  },
);
