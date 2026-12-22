import { z } from "zod";

// Where the maker is on a project's page, as its address says it: which
// destination, which of its parts, which frame.
export const StudioTabKey = z.enum(["frames", "text", "results", "brief"]);
export type StudioTabKey = z.infer<typeof StudioTabKey>;

export interface StudioPlace {
  destination: string;
  tab: StudioTabKey;
  frame: string | null;
}

const Query = z.object({
  destination: z.string().optional().catch(undefined),
  tab: StudioTabKey.catch("frames"),
  frame: z.string().optional().catch(undefined),
});

// The place an address asks for, held to what the plan has: an unknown
// destination opens the first, an unknown frame none in particular.
export function studioPlace(
  query: Record<string, unknown>,
  destinations: { destinationId: string; slots: { key: string }[] }[],
): StudioPlace {
  const asked = Query.parse(query);
  const found = destinations.find((d) => d.destinationId === asked.destination);
  const destination = found ?? destinations[0];
  return {
    destination: destination?.destinationId ?? "",
    tab: found ? asked.tab : "frames",
    frame:
      found?.slots.some((s) => s.key === asked.frame) && asked.frame
        ? asked.frame
        : null,
  };
}
