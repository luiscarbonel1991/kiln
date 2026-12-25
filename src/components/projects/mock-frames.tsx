import type { ReactNode } from "react";
import type { MockFrame } from "@/domain/mock-take";
import { plural } from "@/lib/plural";

// Which of the frames about to go out a mock run made, before they do: each
// one opens its frame, where it can be generated again.
export function MockFrames({
  testId,
  mocks,
  item,
}: {
  testId: string;
  mocks: MockFrame[];
  // The way to one of the frames, by its name.
  item: (mock: MockFrame) => ReactNode;
}) {
  if (mocks.length === 0) return null;
  const one = mocks.length === 1;
  return (
    <div
      data-testid={testId}
      className="flex flex-col gap-1.5 rounded-render border border-border-soft bg-card p-3 font-sans text-[0.8rem] leading-snug"
    >
      <p className="font-semibold text-foreground">
        {plural(mocks.length, "mock take")}, not generated
      </p>
      <p className="text-on-surface-mid">
        To generate {one ? "it" : "one"} again, open it and undo its approval.
        Or go on with {one ? "it as it is" : "them as they are"}.
      </p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-x-4">
        {mocks.map((mock) => (
          <li key={mock.key}>{item(mock)}</li>
        ))}
      </ul>
    </div>
  );
}

// A link to a frame in that list, tall enough for a thumb.
export const MOCK_FRAME_LINK =
  "inline-flex min-h-9 items-center font-semibold text-primary hover:underline";

export const exportLabel = (
  destination: string,
  delivered: boolean,
  mocks: number,
): string =>
  mocks > 0
    ? `Export with ${plural(mocks, "mock take")} (.zip)`
    : `Export ${destination}${delivered ? " again" : ""} (.zip)`;
