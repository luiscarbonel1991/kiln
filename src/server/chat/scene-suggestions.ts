import { z } from "zod";
import { frameSlots } from "@/domain/frame-view";
import { parseSlotCardId, type SlotRef } from "@/domain/plan";
import { providerBlock } from "@/lib/provider-block";
import { healthForReader } from "@/lib/provider-key-words";
import {
  heldBack,
  SceneChange,
  type SuggestedState,
  suggestedState,
} from "@/lib/scene-change";
import { type SceneOffer, sceneOffer, takeable } from "@/lib/scene-offer";
import { inertLines, inertOf } from "@/lib/slot-tune";
import { providerMode } from "@/providers/mode";
import type { KilnMessage } from "@/server/chat/messages";
import { followedProduct } from "@/server/followed-product";
import { sceneQuotes, scenesUpToDate } from "@/server/generation-queue";
import { projectGenerationState } from "@/server/generation-repository";
import type { MakerRef } from "@/server/maker-repository";
import { monthFits, monthLimit } from "@/server/month-limit";
import { loadProjectBoard } from "@/server/project-repository";
import { providerHealth } from "@/server/provider-health";

// Where each change an agent suggested for a scene stands now, by its call:
// read from the project's plan, so a card offers Apply only when the scene
// would take it, and a new take only at the price the queue would charge.

export interface SuggestionView extends SuggestedState {
  // What keeps the change from the scene's prompt (its own prompt, a field
  // written in the editor), as Tune says it.
  notes: string[];
  // Whether any of it still reaches the scene's next take.
  reads: boolean;
  // The scene's last take was made with it.
  taken: boolean;
  // Its next take, once the change is in place: null while nothing can be
  // asked of the scene. Only the conversation's last ideas offer one.
  offer: Pick<SceneOffer, "next" | "refusal" | "providers"> | null;
  // The scene has no take yet: its next one is the first.
  first: boolean;
  // A take is on its way: the project's state to follow until it lands.
  making: { projectId: string; version: string } | null;
}

interface Suggested {
  id: string;
  project: string;
  frame: string;
  ref: SlotRef;
  change: SceneChange;
  // In the conversation's last message; a notice of Kiln's does not count.
  last: boolean;
}

const Input = SceneChange.extend({ project: z.string(), frame: z.string() });

const isNotice = ({ parts }: KilnMessage): boolean =>
  parts.length > 0 && parts.every((part) => part.type === "data-kiln-event");

function suggestedIn(messages: readonly KilnMessage[]): Suggested[] {
  const last = messages.findLastIndex((message) => !isNotice(message));
  return messages.flatMap((message, i) =>
    message.parts.flatMap((part): Suggested[] => {
      if (part.type !== "tool-suggest_tuning") return [];
      const { toolCallId, state, input } = part as {
        toolCallId: string;
        state: string;
        input?: unknown;
      };
      const parsed = Input.safeParse(input);
      if (state !== "output-available" || !parsed.success) return [];
      const { project, frame, ...change } = parsed.data;
      const ref = parseSlotCardId(frame);
      return ref
        ? [
            {
              id: toolCallId,
              project,
              frame,
              ref,
              change,
              last: i === last,
            },
          ]
        : [];
    }),
  );
}

const GONE: SuggestionView = {
  state: "gone",
  changes: [],
  why: null,
  warning: null,
  notes: [],
  reads: false,
  taken: false,
  offer: null,
  first: false,
  making: null,
};

async function onProject(
  maker: MakerRef,
  project: string,
  suggested: Suggested[],
): Promise<[string, SuggestionView][]> {
  // Before the board, as the project's page reads them: what ends between the
  // two is on the board.
  const { jobs, mounts, version } = await projectGenerationState(
    maker,
    project,
  );
  const loaded = await loadProjectBoard(maker, project);
  const plan = loaded?.board.plan;
  if (!plan) return suggested.map((s) => [s.id, GONE]);
  const { cards, master } = loaded.board;
  const product = followedProduct(loaded);
  const slots = new Map(
    frameSlots(
      plan,
      Object.fromEntries(cards.map((c) => [c.id, c])),
      jobs,
      mounts,
    ).map((s) => [s.cardId, s]),
  );
  const standing = suggested.map((s) => {
    const at = slots.get(s.frame);
    if (!at) return { ...s, view: GONE };
    const card = cards.find((c) => c.id === s.frame);
    const state = suggestedState({
      plan,
      ref: s.ref,
      change: s.change,
      product,
      masterUrl: master?.assetUrl,
      view: at.view,
    });
    const { inert, reads } = heldBack(s.change, inertOf(card));
    const making = at.view.inBatch || at.view.state === "generating";
    return {
      ...s,
      view: {
        ...state,
        notes: inertLines(inert),
        reads,
        taken: false,
        offer: null,
        first: at.view.state === "queued",
        making: making ? { projectId: project, version } : null,
      } satisfies SuggestionView,
    };
  });
  const taken = await scenesUpToDate(maker, project, [
    ...new Set(
      standing.flatMap((s) =>
        s.view.state === "in-place" && s.view.reads ? [s.frame] : [],
      ),
    ),
  ]);
  const views = standing.map((s) => ({
    ...s,
    view: {
      ...s.view,
      taken: s.view.state === "in-place" && s.view.reads && taken.has(s.frame),
    },
  }));
  // A take is priced only where the maker would ask for it next: a scene that
  // can be taken, with a change in place that its last take does not show;
  // once a scene, on its last idea in place.
  const priced = new Map(
    views
      .filter((s) => {
        const at = slots.get(s.frame);
        return (
          s.last &&
          s.view.state === "in-place" &&
          s.view.reads &&
          !s.view.taken &&
          at !== undefined &&
          takeable(at.slot, at.view) &&
          cards.some((c) => c.id === s.frame)
        );
      })
      .map((s) => [s.frame, s.id]),
  );
  const offers = master
    ? await offersOf(maker, project, [...priced.keys()], (frame) => {
        const at = slots.get(frame);
        const card = cards.find((c) => c.id === frame);
        return at
          ? { slot: at.slot, realism: at.realism, view: at.view, card }
          : null;
      })
    : {};
  return views.map((s) => [
    s.id,
    {
      ...s.view,
      offer: priced.get(s.frame) === s.id ? (offers[s.frame] ?? null) : null,
    },
  ]);
}

// What the board offers for each frame's next take (sceneOffer), read once
// for all of them.
async function offersOf(
  maker: MakerRef,
  project: string,
  frames: string[],
  at: (
    frame: string,
  ) => Pick<
    Parameters<typeof sceneOffer>[0],
    "slot" | "realism" | "view" | "card"
  > | null,
): Promise<Record<string, SceneOffer | null>> {
  if (frames.length === 0) return {};
  const mode = providerMode();
  const limit = await monthLimit(maker);
  const ask = limit.whose === "member" ? limit.ask : null;
  const [health, quotes, fits] = await Promise.all([
    providerHealth(maker).then((h) => healthForReader(h, ask)),
    sceneQuotes(maker, project, frames),
    mode === "live" ? monthFits(maker) : () => true,
  ]);
  return Object.fromEntries(
    frames.flatMap((frame) => {
      const found = at(frame);
      if (!found) return [];
      const { card } = found;
      return [
        [
          frame,
          sceneOffer({
            ...found,
            quote: quotes[frame],
            blocked: card
              ? providerBlock(health, card.model.provider, mode, ask)
              : null,
            waits: false,
            fits,
            ask,
          }),
        ],
      ];
    }),
  );
}

export async function sceneSuggestions(
  maker: MakerRef,
  messages: readonly KilnMessage[],
): Promise<Record<string, SuggestionView>> {
  const byProject = Map.groupBy(suggestedIn(messages), (s) => s.project);
  const views = await Promise.all(
    [...byProject].map(([project, suggested]) =>
      onProject(maker, project, suggested),
    ),
  );
  return Object.fromEntries(views.flat());
}
