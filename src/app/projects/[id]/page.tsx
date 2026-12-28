import Link from "next/link";
import { notFound } from "next/navigation";
import { ChatPanel } from "@/components/chat/chat-panel";
import type {
  BatchEstimate,
  BatchRefusal,
} from "@/components/projects/generation-panel";
import { GenerationPoller } from "@/components/projects/generation-poller";
import {
  boardRows,
  ProjectBoard,
  takeableCardIds,
  waitingCardIds,
} from "@/components/projects/project-board";
import { ProjectsHeader } from "@/components/projects/projects-header";
import { requestModelLabel } from "@/domain/generation-request";
import { modelLabel } from "@/domain/model-defaults";
import { type ProjectPlan, parseSlotCardId } from "@/domain/plan";
import { projectCost } from "@/domain/project-cost";
import { cardsWithOwnPrompt } from "@/lib/project-refresh";
import { providerBlock } from "@/lib/provider-block";
import { healthForReader, type ReadersHealth } from "@/lib/provider-key-words";
import { CATALOG } from "@/lib/recipes";
import { studioPlace } from "@/lib/studio-place";
import { takesOnShow } from "@/lib/takes-on-show";
import { providerMode } from "@/providers/mode";
import { chatPanelData } from "@/server/chat/chat-view";
import { cutoutsOn } from "@/server/cutout-view";
import { projectDrafts } from "@/server/etsy-drafts";
import {
  estimateProjectCards,
  scenePrompts,
  sceneQuotes,
} from "@/server/generation-queue";
import {
  mockTakes,
  outputFacts,
  projectGenerationState,
  projectSpend,
  QueueRefusal,
} from "@/server/generation-repository";
import { makerPage } from "@/server/guarded";
import type { CurrentMaker, MakerRef } from "@/server/maker-repository";
import { getMakerBrand, getMakerPreferences } from "@/server/maker-repository";
import { monthFits, monthLimit } from "@/server/month-limit";
import { productDrift } from "@/server/product-version";
import { loadProjectBoard } from "@/server/project-repository";
import { type ProviderHealth, providerHealth } from "@/server/provider-health";
import { frameSettings } from "@/server/setting-view";
import { resultsConnector } from "@/server/shop-connector";
import { takeRoutes } from "@/server/take-routes";
import { textWorstCase } from "@/server/text-calls";

const destinationName = (id: string | undefined) =>
  CATALOG.destinations.find((d) => d.id === id)?.name ?? id ?? "";

// The estimate of a batch of every waiting scene, built exactly as the queue
// would build it: each card's model and price, and a line for each provider
// it uses that may not answer. The queue's refusal comes back as its reason;
// null when there is nothing to generate or no reference yet.
async function batchEstimate(
  maker: MakerRef,
  projectId: string,
  cardIds: string[],
  plan: ProjectPlan,
  // The providers' health, already in its reader's words (healthForReader).
  health: ReadersHealth<ProviderHealth>[],
  // Whom a member asks about a key; null for the owner.
  ask: string | null,
): Promise<BatchEstimate | BatchRefusal | null> {
  if (cardIds.length === 0) return null;
  try {
    const { cards, models, fallbacks, look } = await estimateProjectCards(
      maker,
      projectId,
      cardIds,
    );
    const labelOf = (cardId: string) => {
      const ref = parseSlotCardId(cardId);
      const label = plan.destinations
        .find((d) => d.destinationId === ref?.destinationId)
        ?.slots.find((s) => s.key === ref?.slotKey)?.label;
      if (!label) return cardId;
      // The batch covers every destination, not only the one on show.
      return plan.destinations.length > 1
        ? `${destinationName(ref?.destinationId)}: ${label}`
        : label;
    };
    // A provider that cannot take a paid call now (no key, a rejected key)
    // refuses the batch before the click, with why (DOGFOOD #44).
    const blocked = [
      ...new Set(cards.map((c) => c.request.model.provider)),
    ].flatMap((provider) => {
      const why = providerBlock(health, provider, providerMode(), ask);
      return why ? [why] : [];
    });
    if (blocked.length > 0) {
      return { refusal: blocked.join(" "), provider: true };
    }
    const warnings = health.flatMap((h) => {
      const count = cards.filter(
        (c) => c.request.model.provider === h.provider,
      ).length;
      if (count === 0 || (h.keyPresent && !h.lastError)) return [];
      const cardsText = count === 1 ? "1 card uses" : `${count} cards use`;
      return [
        h.lastError
          ? `${cardsText} ${h.label}, whose last call failed: ${h.lastError.message}`
          : `${cardsText} ${h.label}, which has no API key.`,
      ];
    });
    return {
      count: cards.length,
      typicalMicros: cards.reduce((t, c) => t + c.typicalMicros, 0),
      maxMicros: cards.reduce((t, c) => t + c.maxMicros, 0),
      models,
      fallbacks,
      look,
      cards: cards.map((c) => ({
        cardId: c.cardId,
        label: labelOf(c.cardId),
        model: requestModelLabel(c.request),
        fallbacks: c.next.map(modelLabel),
        typicalMicros: c.typicalMicros,
        maxMicros: c.maxMicros,
      })),
      warnings,
    };
  } catch (error) {
    if (error instanceof QueueRefusal) {
      return { refusal: error.message, provider: error.reason === "provider" };
    }
    return null;
  }
}

// The Project board: the storyboard of a planned project.
// Dynamic per request (no static params); a project of another maker or an
// unknown id is a 404. `?chat=1` opens the project's chat beside the board
// (full screen on a phone).
// What a design's page says of its drawings (the studio's image cards).
function designLine(
  cards: { type: string; outputs: string[]; vectorUrl?: string }[],
): string {
  const drawings = cards.filter((c) => c.type === "image");
  const drawn = drawings.filter((c) => c.outputs[0]);
  const traced = drawn.filter((c) => c.vectorUrl).length;
  return `A design: ${drawn.length} of ${drawings.length} drawings drawn, ${traced} traced. They live in the studio, and the chat's SVG specialist works on them too.`;
}

// The frame `?ask=etsy.hero` names, as the chat's message starts: read from
// the plan, so the address never writes the maker's words.
function askedFrame(plan: ProjectPlan | null | undefined, asked: unknown) {
  const ref = typeof asked === "string" ? parseSlotCardId(asked) : null;
  const slot = plan?.destinations
    .find((d) => d.destinationId === ref?.destinationId)
    ?.slots.find((s) => s.key === ref?.slotKey);
  if (!ref || !slot || typeof asked !== "string") return undefined;
  return {
    about: `About ${destinationName(ref.destinationId)}'s ${slot.label} (${asked}): `,
    ...(slot.fill === "scene"
      ? { question: "what would you change?", specialist: "scenes" as const }
      : { question: "" }),
  };
}

export default makerPage(async function ProjectBoardPage(
  maker: CurrentMaker,
  {
    params,
    searchParams,
  }: {
    params: Promise<{ id: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
  },
) {
  const { id } = await params;
  const query = await searchParams;
  const chatOpen = query.chat === "1";
  // Before the board, so the board is never the older of the two: a mount that
  // ends between them is on it, and a state read too soon only polls once more.
  const generation = await projectGenerationState(maker, id);
  const loaded = await loadProjectBoard(maker, id);
  if (!loaded) notFound();
  const { board, product, version } = loaded;
  // Whether the product changed since the project was built from it, and the
  // cards whose current output shows an earlier version.
  const drift = product && version ? productDrift(product, version) : null;
  const shown = board.cards.flatMap((c) => c.outputs.slice(0, 1));
  const facts = await outputFacts(maker, board.id, shown);
  const mocks = await mockTakes(maker, board.id, takesOnShow(board));
  const earlier = version?.hash
    ? board.cards
        .filter((c) => {
          const fact = c.outputs[0] ? facts.get(c.outputs[0]) : undefined;
          return fact !== undefined && fact.productHash !== version.hash;
        })
        .map((c) => c.id)
    : [];
  // What Kiln read in each shown take, by card (null: never checked).
  const checks = Object.fromEntries(
    board.cards.flatMap((c) => {
      const fact = c.outputs[0] ? facts.get(c.outputs[0]) : undefined;
      return fact && c.type === "image" ? [[c.id, fact.check]] : [];
    }),
  );
  // The takes Kiln composed from the product's photo, by card: the setting's
  // model label.
  const composed = Object.fromEntries(
    board.cards.flatMap((c) => {
      const fact = c.outputs[0] ? facts.get(c.outputs[0]) : undefined;
      return fact?.composedOn ? [[c.id, fact.composedOn]] : [];
    }),
  );
  const writeUsd = await textWorstCase(maker, "listingCopy");
  const listingPrice = writeUsd === null ? null : `≈ $${writeUsd.toFixed(2)}`;
  // This month's limit as this person may know it: a member reads no amount.
  const limit = await monthLimit(maker);
  const brand = await getMakerBrand(maker);
  const { searchColumns } = await getMakerPreferences(maker);
  // Whom a member asks about a key (null for the owner), and the providers'
  // health as that reader may read it: it goes to the browser.
  const ask = limit.whose === "member" ? limit.ask : null;
  const health = healthForReader(await providerHealth(maker), ask);
  const plan = board.plan;
  const spend = plan ? await projectSpend(maker, board.id) : null;
  const cost =
    plan && spend ? projectCost(plan, spend.byCard, spend.directMicros) : null;
  const rows = plan
    ? boardRows({ ...board, plan }, generation.jobs, generation.mounts)
    : [];
  const ready = plan && board.master;
  const [estimate, quotes, fits] = await Promise.all([
    ready
      ? batchEstimate(maker, board.id, waitingCardIds(rows), plan, health, ask)
      : null,
    ready ? sceneQuotes(maker, board.id, takeableCardIds(rows)) : {},
    providerMode() === "live" ? monthFits(maker) : () => true,
  ]);
  // The scenes' routes, read once: a take and a setting are priced on them.
  const routes = await takeRoutes(maker);
  // Each frame set in a place's setting alone, in this reader's words.
  const settings =
    plan && product
      ? await frameSettings(maker, board.id, {
          notes: health,
          ask,
          route: routes.final,
        })
      : {};
  const chat = chatOpen
    ? await chatPanelData(maker, { projectId: board.id })
    : null;
  const content =
    board.plan && product ? (
      <ProjectBoard
        projectId={board.id}
        board={{ ...board, plan: board.plan }}
        product={product}
        jobs={generation.jobs}
        generation={generation}
        limit={limit}
        estimate={estimate}
        quotes={quotes}
        fits={fits}
        cutouts={cutoutsOn()}
        mode={providerMode()}
        brand={brand}
        notes={health}
        drift={drift}
        earlier={earlier}
        ownPrompts={cardsWithOwnPrompt(board.cards)}
        listingPrice={listingPrice}
        searchSources={searchColumns}
        today={new Date().toLocaleDateString("en-CA")}
        shop={(await resultsConnector(maker))?.label ?? null}
        cost={cost}
        takeRoutes={routes}
        prompts={board.master ? await scenePrompts(maker, board.id) : {}}
        checks={checks}
        composed={composed}
        mocks={mocks}
        drafts={await projectDrafts(maker, board.id)}
        settings={settings}
        place={studioPlace(query, board.plan.destinations)}
        chatOpen={chatOpen}
      />
    ) : (
      <main className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 py-24 text-center">
        <h1 className="font-serif text-2xl text-foreground">{board.name}</h1>
        <p className="font-sans text-sm text-on-surface-mid">
          {board.type === "design"
            ? designLine(board.cards)
            : "This project was made in the studio; it has no plan to show."}
        </p>
        <Link
          href={`/projects/${board.id}/editor`}
          className="font-sans text-sm font-semibold text-primary"
        >
          Open it in the editor
        </Link>
        {board.type === "design" && !chatOpen ? (
          <Link
            href={`/projects/${board.id}?chat=1`}
            className="font-sans text-sm font-semibold text-primary"
          >
            Ask the SVG specialist
          </Link>
        ) : null}
        {/* Drawings the chat queued: the page (and the chat's notice) follow the batch. */}
        <GenerationPoller
          projectId={board.id}
          version={generation.version}
          active={generation.active}
        />
      </main>
    );
  return (
    <div className="flex min-h-full flex-col">
      <ProjectsHeader
        chatHref={
          chatOpen ? `/projects/${board.id}` : `/projects/${board.id}?chat=1`
        }
        pinned={Boolean(chat)}
      >
        <span className="font-mono text-[0.625rem] text-on-surface-dim">
          project
        </span>
      </ProjectsHeader>
      {/* The same tree with the chat or without it: opening it never loses
          what is half-written on the board. */}
      <div data-studio={chat ? "chat" : "full"} className="flex flex-1">
        <div className="min-w-0 flex-1">{content}</div>
        {chat ? (
          <aside className="fixed inset-0 z-40 lg:sticky lg:top-(--projects-header) lg:z-auto lg:h-[calc(100dvh-var(--projects-header))] lg:w-[380px] lg:shrink-0 lg:self-start lg:border-l lg:border-border-soft">
            <ChatPanel
              data={chat}
              projectId={board.id}
              title={board.name}
              closeHref={`/projects/${board.id}`}
              ask={askedFrame(plan, query.ask)}
            />
          </aside>
        ) : null}
      </div>
    </div>
  );
});
