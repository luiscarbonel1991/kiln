"use server";

import { refresh } from "next/cache";
import { FrameRef } from "@/lib/frame-ref";
import { type AskedCutout, askFrameCutout } from "@/server/ask-cutout";
import { makerAction } from "@/server/guarded";

// Ask for the product photo's cut-out from a frame (also "Try again"). Server
// Functions are POST-reachable: Zod is the trust boundary. The client names
// only a project and a frame; the product is the project's, read under the
// maker. Free and local, so an owner and a member may both ask. It answers
// that it was asked for, never with the cut-out.
export const cutOutFrameAction = makerAction(
  async (maker, input: unknown): Promise<AskedCutout> => {
    const { projectId, destinationId, slotKey } = FrameRef.parse(input);
    const asked = await askFrameCutout(maker, projectId, {
      destinationId,
      slotKey,
    });
    if ("ok" in asked) refresh();
    return asked;
  },
);
