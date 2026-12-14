"use server";

import { refresh } from "next/cache";
import { MountChoices } from "@/domain/mount";
import { FrameRef } from "@/lib/frame-ref";
import { makerAction } from "@/server/guarded";
import { MountRefusal, mountProduct } from "@/server/mount-repository";

// Mount the product's own photo on a frame's setting, as its take. Free and
// local. The client names only a project, a frame and the choices (bounded
// by Zod, the nudge on its 0.01 grid); every address the mount reads comes
// from rows read under the maker.

const Mount = FrameRef.extend(MountChoices.shape).strict();

export const mountProductAction = makerAction(
  async (maker, input: unknown): Promise<{ ok: true } | { error: string }> => {
    const { projectId, destinationId, slotKey, ...choices } =
      Mount.parse(input);
    try {
      await mountProduct(maker, projectId, { destinationId, slotKey }, choices);
      refresh();
      return { ok: true };
    } catch (error) {
      if (error instanceof MountRefusal) return { error: error.message };
      throw error;
    }
  },
);
