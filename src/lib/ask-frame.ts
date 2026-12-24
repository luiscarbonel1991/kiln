import { parseSlotCardId } from "@/domain/plan";

// The project's page with its chat open beside one frame, and the question
// about it ready to send.

export function frameHref(
  projectId: string,
  frame: string,
  { chat = true }: { chat?: boolean } = {},
): string {
  const ref = parseSlotCardId(frame);
  const query = new URLSearchParams({
    ...(ref ? { destination: ref.destinationId, frame: ref.slotKey } : {}),
    ...(chat ? { chat: "1" } : {}),
  });
  return `/projects/${projectId}?${query}`;
}

// The same page once its question is asked.
export function withoutAsk(href: string): string {
  const { pathname, searchParams } = new URL(href);
  searchParams.delete("ask");
  return `${pathname}?${searchParams}`;
}

export const askHref = (projectId: string, frame: string): string =>
  `${frameHref(projectId, frame)}&${new URLSearchParams({ ask: frame })}`;
