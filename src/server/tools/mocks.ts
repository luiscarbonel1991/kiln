import { z } from "zod";
import { type MockFrame, mockList } from "@/domain/mock-take";

// What a tool that sends frames out asks about a mock run's takes: the agent
// names the ones it told the maker of, and each other one is refused.
export const ShownMocks = z
  .array(z.string().min(1))
  .max(100)
  .optional()
  .describe(
    "Only after a refusal named mock takes and the maker chose to send them as they are: those frames' keys.",
  );

export function mocksRefusal(
  unseen: MockFrame[],
  shown: string[] | undefined,
): string {
  const keys = [...(shown ?? []), ...unseen.map((m) => m.key)];
  return `${mockList(unseen)} Tell the maker which they are: they can generate them again, or, if they say to send them as they are, call this again with mocks: ${JSON.stringify(keys)}.`;
}
