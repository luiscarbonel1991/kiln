"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import {
  type DeliverResult,
  deliverDestination,
} from "@/server/deliver/deliver-destination";
import { makerAction } from "@/server/guarded";

// Deliver one destination of a planned project from the board
// (src/server/deliver/deliver-destination.ts): the zip's link, which the
// board downloads. Server Functions are POST-reachable: Zod is the trust
// boundary.

const Input = z.object({
  projectId: z.string().min(1),
  destinationId: z.string().min(1),
  mocks: z.array(z.string().min(1)).max(100).optional(),
});

export const deliverAction = makerAction(
  async (maker, input: unknown): Promise<DeliverResult> => {
    const { projectId, destinationId, mocks } = Input.parse(input);
    const result = await deliverDestination(
      maker,
      projectId,
      destinationId,
      mocks,
    );
    // A refusal over a mock shows the frames it names, too.
    if ("url" in result || result.mocks) refresh();
    return result;
  },
);
