import { z } from "zod";

// A project's frame, as a board's action names it: a project and a slot.
// Server Functions are POST-reachable, so this is the trust boundary.
export const FrameRef = z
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
