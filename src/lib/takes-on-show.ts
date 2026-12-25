import type { Card } from "@/domain/card";
import type { ProjectPlan } from "@/domain/plan";

// Every take a project's board shows, by address: each card's own, and a scene
// approved on one destination and repeated on another, which has no card there.
export function takesOnShow(board: {
  cards: Pick<Card, "outputs">[];
  plan: Pick<ProjectPlan, "destinations"> | null;
}): string[] {
  return [
    ...board.cards.flatMap((c) => c.outputs.slice(0, 1)),
    ...(board.plan?.destinations ?? []).flatMap((d) =>
      d.slots.flatMap((s) => s.approvedOutput ?? []),
    ),
  ];
}
