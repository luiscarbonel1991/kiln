import type { Prisma } from "@prisma/client";

// A project's realism written straight into its saved plan, for the database
// tests: the project's default and the frames' own choices, by frame id
// ("etsy.hero"). `null` takes a choice away. The database is imported lazily:
// a file that imports this fixture still loads without one.

type Realism = "composed" | "generated";

interface SavedPlan {
  realism?: Realism;
  destinations: {
    destinationId: string;
    slots: ({ key: string; realism?: Realism } & Record<string, unknown>)[];
  }[];
}

export async function savedPlan(projectId: string): Promise<SavedPlan> {
  const { db } = await import("@/lib/db");
  const row = await db.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { plan: true },
  });
  return row.plan as unknown as SavedPlan;
}

export async function savedSlot(projectId: string, frame: string) {
  const [destinationId, key] = frame.split(".");
  const slot = (await savedPlan(projectId)).destinations
    .find((d) => d.destinationId === destinationId)
    ?.slots.find((s) => s.key === key);
  if (!slot) throw new Error(`no ${frame}`);
  return slot;
}

export function withRealism(
  plan: SavedPlan,
  choice: {
    project?: Realism | null;
    frames?: Record<string, Realism | null>;
  },
): SavedPlan {
  const { realism: was, ...rest } = plan;
  const project = choice.project === undefined ? was : choice.project;
  return {
    ...rest,
    ...(project ? { realism: project } : {}),
    destinations: plan.destinations.map((d) => ({
      ...d,
      slots: d.slots.map(({ realism: own, ...slot }) => {
        const asked = choice.frames?.[`${d.destinationId}.${slot.key}`];
        const next = asked === undefined ? own : asked;
        return { ...slot, ...(next ? { realism: next } : {}) } as typeof slot;
      }),
    })),
  };
}

export async function saveRealism(
  projectId: string,
  choice: Parameters<typeof withRealism>[1],
): Promise<void> {
  const { db } = await import("@/lib/db");
  await db.project.update({
    where: { id: projectId },
    data: {
      plan: withRealism(
        await savedPlan(projectId),
        choice,
      ) as unknown as Prisma.InputJsonValue,
    },
  });
}
