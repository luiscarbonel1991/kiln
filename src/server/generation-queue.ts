import { randomUUID } from "node:crypto";
import type { Card } from "@/domain/card";
import {
  estimateGeneration,
  estimateVideo,
  type ImagePrice,
  imagePrice,
  toMicros,
} from "@/domain/generation-cost";
import {
  buildGenerationRequest,
  buildVersionRequest,
  buildVideoRequest,
  type GenerationRequest,
  modelKindOf,
  VideoNeedsScene,
} from "@/domain/generation-request";
import { destinationImageSize, sizeOn } from "@/domain/image-size";
import {
  checkModel,
  type ModelKind,
  modelEntry,
  modelLabel,
  PROVIDER_LABELS,
  type ProviderId,
} from "@/domain/model-defaults";
import {
  canRunRequest,
  type RouteEntry,
  roleRoute,
  routeCandidates,
  worstCase,
} from "@/domain/model-routing";
import {
  parseSlotCardId,
  type SlotRef,
  settingCardId,
  settingRefusal,
  slotCardId,
  slotRecipeId,
  takeRefusal,
  versionSource,
  videoSettings,
} from "@/domain/plan";
import { projectProduct, slotProduct } from "@/domain/plan-look";
import { SEED_BRAND } from "@/domain/seed";
import { buildSettingRequest } from "@/domain/setting-request";
import { cardReference } from "@/lib/card-reference";
import { db, hasDatabase } from "@/lib/db";
import { env } from "@/lib/env";
import { queueNoKeyLine } from "@/lib/provider-key-words";
import { CATALOG, findRecipe, SEED_RECIPES } from "@/lib/recipes";
import type { SceneQuote } from "@/lib/scene-offer";
import type { SettingPage } from "@/lib/setting-words";
import { storeAsset } from "@/providers/asset-bytes";
import { hasProviderKey, providerKeyId } from "@/providers/keys";
import { providerMode } from "@/providers/mode";
import {
  getImageProvider,
  getVideoProvider,
  getVisionProvider,
} from "@/providers/registry";
import {
  budget,
  claimJobs,
  completeJob,
  enqueueBatch,
  failJob,
  fallBackJob,
  markCallStarted,
  QueueRefusal,
  readUnlisted,
  recordCost,
  renewLease,
  requeueExpired,
  type UnlistedModels,
} from "@/server/generation-repository";
import { createWorker, type Worker } from "@/server/generation-worker";
import type { MakerRef } from "@/server/maker-repository";
import { getMakerRoutes } from "@/server/maker-repository";
import { fitsThisMonth, inMembersWords, memberAsk } from "@/server/month-limit";
import { ensureMountWorker } from "@/server/mount-worker";
import { loadProject, loadProjectBoard } from "@/server/project-repository";
import { providerReach, withStarterKeys } from "@/server/provider-keys";
import { checkProjectTake } from "@/server/qc/project-take";
import { sceneLookPlan } from "@/server/scene-look";
import { markSetting } from "@/server/setting-marker";

// The queue's entry points for the app: estimate and enqueue a planned
// project's cards, and the per-process worker.

// A model the batch runs, with what prices it (an image's quality, a video's
// resolution) and how many cards use it.
export interface BatchModel {
  provider: ProviderId;
  model: string;
  label: string;
  quality: ImagePrice["quality"];
  resolution: string | null;
  count: number;
}

export interface CardEstimate {
  cardId: string;
  request: GenerationRequest;
  typicalMicros: number;
  // The worst case along its route: one charged call at most, so the dearest
  // model's max (its own when it does not fall back).
  maxMicros: number;
  // The models it may move to, in order (Settings → Models).
  next: RouteEntry[];
}

// A model some of the batch's cards may move to, and how many.
export interface BatchFallback {
  label: string;
  count: number;
}

const NONE_UNLISTED: UnlistedModels = {};

// The day a provider's key check found it no longer lists this model; null
// when it still does (or was never checked).
function unlistedSince(
  unlisted: UnlistedModels,
  model: { provider: ProviderId; model: string },
): string | null {
  const found = unlisted[model.provider];
  return found?.models.includes(model.model) ? found.at.slice(0, 10) : null;
}

// Whether a model of a route may run this request now: one Kiln offers for the
// request's kind, priced for it and able to take it, its provider keyed in a
// live run (and, for a video, able to render), and still listed by its
// provider when the key was last checked.
export function runnableEntry(
  entry: RouteEntry,
  request: GenerationRequest,
  unlisted: UnlistedModels = NONE_UNLISTED,
): boolean {
  return (
    checkModel(entry, modelKindOf(request)).ok &&
    canRunRequest(entry, request) &&
    (providerMode() === "mock" || hasProviderKey(entry.provider)) &&
    (request.kind === "image" ||
      (request.kind === "setting"
        ? getImageProvider(entry.provider).generateBytes !== undefined
        : getVideoProvider(entry.provider) !== undefined)) &&
    unlistedSince(unlisted, entry) === null
  );
}

// The card's own model first, then the models after it in its role's route
// (final for a scene, video for a video) that may run its request.
export function cardRoute(
  request: GenerationRequest,
  routes: Awaited<ReturnType<typeof getMakerRoutes>>,
  unlisted: UnlistedModels = NONE_UNLISTED,
): { next: RouteEntry[]; maxMicros: number | null } {
  const { provider, model, quality, resolution } = request.model;
  const start: RouteEntry = {
    provider,
    model,
    ...(quality ? { quality } : {}),
    ...(resolution ? { resolution } : {}),
  };
  const role = request.kind === "video" ? "video" : "final";
  const next = routeCandidates(roleRoute(routes, role), start)
    .slice(1)
    .filter((entry) => runnableEntry(entry, request, unlisted));
  const worst = worstCase(request, [start, ...next]);
  return { next, maxMicros: worst === null ? null : toMicros(worst) };
}

// A request's model as a batch lists it.
function batchModelOf(request: GenerationRequest): BatchModel {
  return {
    provider: request.model.provider,
    model: request.model.model,
    label: modelLabel(request.model),
    quality:
      request.kind !== "video"
        ? (imagePrice(request.model)?.quality ?? null)
        : null,
    resolution:
      request.kind === "video"
        ? (request.model.resolution ?? "720p")
        : sizeOn(request.model, request.model.aspect) === "2k"
          ? "2K"
          : null,
    count: 1,
  };
}

// "openai gpt-image-2 medium", "google gemini-omni-1.2-flash 720p".
const batchLabel = (m: BatchModel) =>
  [m.provider, m.model, m.quality, m.resolution].filter(Boolean).join(" ");

// A card's model must be one Kiln offers for its kind, still listed by its
// provider when the key was last checked, and in a live run its provider
// needs a key: refused with the reason, never swapped for another.
async function assertRunnable(
  maker: MakerRef,
  model: { provider: ProviderId; model: string },
  kind: ModelKind,
  cardId: string,
  unlisted: UnlistedModels,
): Promise<void> {
  const check = checkModel(model, kind);
  if (!check.ok) {
    throw new QueueRefusal("model", `${cardId}: ${check.message}`);
  }
  const since = unlistedSince(unlisted, model);
  if (since) {
    throw new QueueRefusal(
      "model",
      `${cardId}: ${PROVIDER_LABELS[model.provider]} no longer offers ${check.entry.label} (its model list, checked ${since}) — pick another model.`,
    );
  }
  if (providerMode() === "live" && !hasProviderKey(model.provider)) {
    // Whom to ask and why no key is in reach are read only when refusing;
    // if either cannot be read, the refusal still stands, in the words of
    // before (as openDirectCall in direct-spend.ts).
    const [ask, reach] = await Promise.all([
      memberAsk(maker).catch(() => null),
      providerReach(maker).catch(() => null),
    ]);
    throw new QueueRefusal(
      "provider",
      queueNoKeyLine(
        cardId,
        check.entry.label,
        PROVIDER_LABELS[model.provider],
        ask,
        { reach: reach?.[model.provider].reach, token: !maker.member },
      ),
    );
  }
}

// What each scene card's next take would send, built exactly as the queue
// builds a request. A version is built at queue time from its source's
// approval, so it has none here.
async function sceneRequests(
  maker: MakerRef,
  projectId: string,
): Promise<Record<string, ReturnType<typeof buildGenerationRequest>>> {
  const project = await loadProject(maker, projectId);
  if (!project?.master || !project.understanding) return {};
  const board = await loadProjectBoard(maker, projectId);
  const plan = board?.board.plan;
  const requests: Awaited<ReturnType<typeof sceneRequests>> = {};
  for (const card of project.cards) {
    if (card.type !== "image") continue;
    const ref = parseSlotCardId(card.id);
    const slot = plan?.destinations
      .find((d) => d.destinationId === ref?.destinationId)
      ?.slots.find((s) => s.key === ref?.slotKey);
    if (slot?.fill !== "scene" || slot.versionOf) continue;
    requests[card.id] = buildGenerationRequest({
      card,
      master:
        plan && board?.product
          ? cardReference(plan, card.id, project.master, board.product)
          : project.master,
      understanding: project.understanding,
      recipe: findRecipe(card.recipeId) ?? SEED_RECIPES[0],
      brand: SEED_BRAND,
    });
  }
  return requests;
}

// The same, free to read (DOGFOOD #42): the whole prompt, what it must never
// show, and how many images go with the reference.
export async function scenePrompts(
  maker: MakerRef,
  projectId: string,
): Promise<
  Record<string, { prompt: string; negative: string; images: number }>
> {
  return Object.fromEntries(
    Object.entries(await sceneRequests(maker, projectId)).map(([id, r]) => [
      id,
      { prompt: r.prompt, negative: r.negative, images: r.imageInputs.length },
    ]),
  );
}

// The scenes whose last take was asked for exactly as the next one would be:
// it already shows every choice made since. A test take does not count: the
// scene still waits for its real one.
export async function scenesUpToDate(
  maker: MakerRef,
  projectId: string,
  cardIds: string[],
): Promise<Set<string>> {
  if (cardIds.length === 0) return new Set();
  const [requests, takes] = await Promise.all([
    sceneRequests(maker, projectId),
    db.$queryRaw<
      { cardId: string; prompt: string | null; reference: string | null }[]
    >`
      SELECT DISTINCT ON ("cardId") "cardId",
             "request" ->> 'prompt' AS "prompt",
             "request" ->> 'masterAssetUrl' AS "reference"
      FROM "GenerationJob"
      WHERE "projectId" = ${projectId} AND "makerId" = ${maker.id}
        AND "cardId" = ANY(${cardIds}) AND "status" = 'done'
        AND "outputUrl" IS NOT NULL
        AND ("request" ->> 'test') IS DISTINCT FROM 'true'
      ORDER BY "cardId", "finishedAt" DESC`,
  ]);
  return new Set(
    takes
      .filter(({ cardId, prompt, reference }) => {
        const next = requests[cardId];
        return next?.prompt === prompt && next.masterAssetUrl === reference;
      })
      .map((take) => take.cardId),
  );
}

// Build the exact request each card would pay for, from the saved project
// (the client flushes its autosave first), with its estimate.
export async function estimateProjectCards(
  maker: MakerRef,
  projectId: string,
  cardIds: string[],
  // Test takes: each scene at its model's low quality, on that model alone.
  // With `refused`, a card the queue would refuse is put there with its reason
  // and the others are still priced; without it, one refusal ends the batch.
  options: { test?: boolean; refused?: Map<string, QueueRefusal> } = {},
): Promise<{
  cards: CardEstimate[];
  // Every model the cards run (not only the first card's), and the batch's
  // label for them.
  models: BatchModel[];
  model: string;
  // The models cards may move to along their routes.
  fallbacks: BatchFallback[];
  // The text model that looks at each scene once it lands, and how many
  // scenes it looks at; null when none is looked at.
  look: { label: string; count: number } | null;
}> {
  const project = await loadProject(maker, projectId);
  const routes = await getMakerRoutes(maker);
  // What the providers' latest key checks found they no longer list.
  const unlisted =
    providerMode() === "live" && hasDatabase()
      ? await readUnlisted(maker.id)
      : NONE_UNLISTED;
  if (!project?.master || !project.understanding) {
    throw new Error("The project needs a reference image first.");
  }
  const { master, understanding } = project;
  // The look at each scene once it lands, priced with it; a test take, a
  // cheap check of the direction, goes without.
  const look = options.test ? null : await sceneLookPlan(maker);
  const byId = new Map(project.cards.map((c) => [c.id, c]));
  // A video is built from the board (its plan slot, the approved scene it
  // starts from) and the product's spec.
  let board: Awaited<ReturnType<typeof loadProjectBoard>> | undefined;
  const videoEstimate = async (card: Card): Promise<CardEstimate> => {
    board ??= await loadProjectBoard(maker, projectId);
    const ref = parseSlotCardId(card.id);
    const destination = board?.board.plan?.destinations.find(
      (d) => d.destinationId === ref?.destinationId,
    );
    const slot = destination?.slots.find((s) => s.key === ref?.slotKey);
    if (!board?.product || !destination || slot?.fill !== "video") {
      throw new Error(`"${card.id}" is not a video slot of this project.`);
    }
    await assertRunnable(maker, card.model, "video", card.id, unlisted);
    const settings = videoSettings(
      destination,
      slot,
      CATALOG.destinations.find((d) => d.id === destination.destinationId)
        ?.video,
      card.model,
    );
    const source = settings.from
      ? byId.get(slotCardId(destination.destinationId, settings.from))
      : undefined;
    let request: GenerationRequest;
    try {
      // The video animates its start frame: the product in that scene's look.
      const from = destination.slots.find((s) => s.key === settings.from);
      request = buildVideoRequest({
        product: board.board.plan
          ? from
            ? slotProduct(board.product, board.board.plan, from)
            : projectProduct(board.product, board.board.plan)
          : board.product,
        settings,
        scene: source?.fields.scene.value,
        model: card.model,
      });
    } catch (error) {
      if (error instanceof VideoNeedsScene) {
        throw new QueueRefusal("needs-scene", error.message);
      }
      throw error;
    }
    const usd = estimateVideo(request.model, request.durationSec);
    if (usd === null) {
      throw new QueueRefusal(
        "model",
        `No pinned price for ${modelLabel(request.model)} at ${request.durationSec} s.`,
      );
    }
    const route = cardRoute(request, routes, unlisted);
    return {
      cardId: card.id,
      request,
      typicalMicros: toMicros(usd),
      maxMicros: route.maxMicros ?? toMicros(usd),
      next: route.next,
    };
  };
  const cardEstimate = async (id: string): Promise<CardEstimate> => {
    const card: Card | undefined = byId.get(id);
    if (card?.type === "video") {
      return videoEstimate(card);
    }
    if (card?.type !== "image") {
      throw new Error(`"${id}" is not an image card of this project.`);
    }
    // A scene looking down edits Kiln's view from above, when there is one.
    board ??= await loadProjectBoard(maker, projectId);
    const plan = board?.board.plan;
    const ref = parseSlotCardId(card.id);
    const slot = plan?.destinations
      .find((d) => d.destinationId === ref?.destinationId)
      ?.slots.find((s) => s.key === ref?.slotKey);
    // Before the model and its key, whose refusal would hide the real reason.
    // This one is for the words and the price: enqueueBatch refuses the take
    // again behind the project's lock.
    const refusal = plan ? takeRefusal(plan, card.id) : null;
    if (refusal) throw new QueueRefusal("not-in-plan", refusal);
    await assertRunnable(maker, card.model, "image", card.id, unlisted);
    // A version re-frames its source's approved scene, so it waits for it.
    const source =
      plan && slot?.versionOf ? versionSource(plan, slot) : undefined;
    if (slot?.versionOf && !source?.slot.approvedOutput) {
      throw new QueueRefusal(
        "needs-scene",
        `Approve "${source?.slot.label ?? slot.versionOf}" first: "${slot.label}" re-frames it.`,
      );
    }
    if (options.test && (slot?.fill !== "scene" || slot.versionOf)) {
      throw new QueueRefusal(
        "model",
        `${card.id}: a test take is for a scene, not a version or a video.`,
      );
    }
    if (options.test && !modelEntry(card.model)?.qualities?.includes("low")) {
      throw new QueueRefusal(
        "model",
        `${modelLabel(card.model)} has no low quality: a test take runs a GPT Image model at low quality.`,
      );
    }
    const built =
      slot?.versionOf && source?.slot.approvedOutput && board?.product && plan
        ? buildVersionRequest({
            product: slotProduct(board.product, plan, source.slot),
            sourceOutput: source.slot.approvedOutput,
            aspect: slot.aspect ?? card.model.aspect,
            text: Boolean(slot.textTemplate),
            model: card.model,
          })
        : buildGenerationRequest({
            card,
            master:
              plan && board?.product
                ? cardReference(plan, card.id, master, board.product)
                : master,
            understanding,
            recipe: findRecipe(card.recipeId) ?? SEED_RECIPES[0],
            brand: SEED_BRAND,
          });
    // A scene is asked for at the size its destination needs (2K for Etsy);
    // a test take stays a cheap 1K look.
    const size = destinationImageSize(
      built.model.aspect,
      CATALOG.destinations.find((d) => d.id === ref?.destinationId),
    );
    const request = options.test
      ? {
          ...built,
          model: {
            ...built.model,
            quality: "low" as const,
            size: "1k" as const,
          },
          test: true,
        }
      : {
          ...built,
          model: { ...built.model, size },
          ...(look ? { look: look.model } : {}),
        };
    const estimate = estimateGeneration(
      request.model,
      request.model.aspect,
      request.imageInputs.length,
    );
    if (!estimate) {
      throw new QueueRefusal(
        "model",
        `No pinned price for ${modelLabel(request.model)}.`,
      );
    }
    // A test take stays on its model: a cheap check never moves.
    const route = options.test
      ? { next: [], maxMicros: undefined }
      : cardRoute(request, routes, unlisted);
    return {
      cardId: id,
      request,
      typicalMicros: toMicros(estimate.typical + (look?.typical ?? 0)),
      maxMicros:
        (route.maxMicros ?? toMicros(estimate.max)) + toMicros(look?.max ?? 0),
      next: route.next,
    };
  };
  const cards: CardEstimate[] = [];
  for (const id of cardIds) {
    try {
      cards.push(await cardEstimate(id));
    } catch (error) {
      if (!(options.refused && error instanceof QueueRefusal)) throw error;
      options.refused.set(id, error);
    }
  }
  const models = new Map<string, BatchModel>();
  for (const { request } of cards) {
    const entry = batchModelOf(request);
    const key = batchLabel(entry);
    const seen = models.get(key);
    if (seen) seen.count++;
    else models.set(key, entry);
  }
  const list = [...models.values()];
  const fallbacks = new Map<string, BatchFallback>();
  for (const { next } of cards) {
    for (const entry of next) {
      const label = modelLabel(entry);
      const seen = fallbacks.get(label);
      if (seen) seen.count++;
      else fallbacks.set(label, { label, count: 1 });
    }
  }
  return {
    cards,
    models: list,
    model: list.map((m) => `${batchLabel(m)} ×${m.count}`).join(", "),
    fallbacks: [...fallbacks.values()],
    look: (() => {
      const count = cards.filter(
        (c) => c.request.kind === "image" && c.request.look,
      ).length;
      return look && count > 0 ? { label: look.label, count } : null;
    })(),
  };
}

// The queue names the card by its id; the frame that shows the quote is it.
const quoteRefusal = (cardId: string, { message }: QueueRefusal) => ({
  refusal: message.startsWith(`${cardId}: `)
    ? message.slice(cardId.length + 2)
    : message,
});

// What the next take of each of these scenes costs, or why the queue would
// refuse it, each on its own: one scene's refusal says nothing of another's.
export async function sceneQuotes(
  maker: MakerRef,
  projectId: string,
  cardIds: string[],
): Promise<Record<string, SceneQuote>> {
  if (cardIds.length === 0) return {};
  const refused = new Map<string, QueueRefusal>();
  const { cards } = await estimateProjectCards(maker, projectId, cardIds, {
    refused,
  });
  return {
    ...Object.fromEntries(
      cards.map(({ cardId, typicalMicros, maxMicros }) => [
        cardId,
        { typicalMicros, maxMicros },
      ]),
    ),
    ...Object.fromEntries(
      [...refused].map(([cardId, refusal]) => [
        cardId,
        quoteRefusal(cardId, refusal),
      ]),
    ),
  };
}

// Whether a batch of these cards would fit this month's limit, priced as
// enqueueProjectCards prices it (each card's dearest model): a member's yes
// or no before the click, from the cards' saved state, never an amount the
// browser sends. Only live work counts against the limit.
export async function fitsProjectCards(
  maker: MakerRef,
  input: { projectId: string; cardIds: string[] },
): Promise<boolean> {
  if (providerMode() !== "live") return true;
  const { cards } = await estimateProjectCards(
    maker,
    input.projectId,
    input.cardIds,
  );
  return fitsThisMonth(
    maker,
    cards.reduce((total, c) => total + c.maxMicros, 0),
  );
}

// Queue a planned project's cards, or a design's drawings (an agent's draw:
// the studio shows the job and saves around its result), as one batch and
// wake the worker.
export async function enqueueProjectCards(
  maker: MakerRef,
  input: {
    projectId: string;
    cardIds: string[];
    shownMaxMicros?: number;
    // The chat conversation whose paid tool queues them.
    sessionId?: string;
    // Test takes (estimateProjectCards).
    test?: boolean;
  },
) {
  const planned = await db.project.findFirst({
    where: { id: input.projectId, makerId: maker.id },
    select: { plan: true, type: true },
  });
  if (!planned || (planned.plan === null && planned.type !== "design")) {
    throw new Error(
      "Only a planned project or a design generates through the queue.",
    );
  }
  const { cards, model } = await estimateProjectCards(
    maker,
    input.projectId,
    input.cardIds,
    { test: input.test },
  );
  const result = await enqueueBatch({
    makerId: maker.id,
    projectId: input.projectId,
    mode: providerMode(),
    model,
    jobs: cards.map((c) => ({
      cardId: c.cardId,
      request: c.request,
      estimateMicros: c.maxMicros,
      next: c.next,
    })),
    shownMaxMicros: input.shownMaxMicros,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    memberId: maker.member?.id ?? null,
  }).catch(async (error) => {
    throw await inMembersWords(maker, error);
  });
  ensureGenerationWorker()?.wake();
  return result;
}

type LoadedBoard = NonNullable<Awaited<ReturnType<typeof loadProjectBoard>>>;

// What a studio's settings are priced with, whichever the frame: what the
// providers' latest key checks found they no longer list, and its routes.
async function settingPricing(maker: MakerRef) {
  const [unlisted, routes] = await Promise.all([
    providerMode() === "live" && hasDatabase()
      ? readUnlisted(maker.id)
      : NONE_UNLISTED,
    getMakerRoutes(maker),
  ]);
  return { unlisted, routes };
}

// A frame's setting (the place alone, with a marker where the product goes),
// built from the plan and the product as they are now, never from the frame's
// card (its editor prompt and fields describe the product scene), and priced
// as a 2K scene of the frame's model with no references, along its route.
async function priceSetting(
  maker: MakerRef,
  loaded: LoadedBoard,
  ref: SlotRef,
  { unlisted, routes }: Awaited<ReturnType<typeof settingPricing>>,
): Promise<CardEstimate> {
  const plan = loaded.board.plan;
  const product = loaded.product;
  if (!plan || !product) {
    throw new QueueRefusal(
      "not-in-plan",
      "Only a planned project with a product has settings.",
    );
  }
  const refusal = settingRefusal(plan, ref);
  if (refusal) throw new QueueRefusal("not-in-plan", refusal);
  const frameId = slotCardId(ref.destinationId, ref.slotKey);
  const card = loaded.board.cards.find((c) => c.id === frameId);
  const destination = plan.destinations.find(
    (d) => d.destinationId === ref.destinationId,
  );
  if (card?.type !== "image" || !destination) {
    throw new QueueRefusal(
      "not-in-plan",
      "Only a frame set in a place has a setting of its own.",
    );
  }
  // A refusal names the frame, not the setting's own id.
  await assertRunnable(maker, card.model, "image", frameId, unlisted);
  const request = buildSettingRequest({
    plan,
    ref,
    product,
    model: card.model,
    defaults: findRecipe(
      slotRecipeId(destination.shotListId, destination.destinationId),
    )?.fieldDefaults,
  });
  const estimate = estimateGeneration(request.model, request.model.aspect, 0);
  if (!estimate) {
    throw new QueueRefusal(
      "model",
      `No pinned price for ${modelLabel(request.model)}.`,
    );
  }
  const route = cardRoute(request, routes, unlisted);
  return {
    cardId: settingCardId(ref.destinationId, ref.slotKey),
    request,
    typicalMicros: toMicros(estimate.typical),
    maxMicros: route.maxMicros ?? toMicros(estimate.max),
    next: route.next,
  };
}

async function settingEstimate(
  maker: MakerRef,
  input: { projectId: string; destinationId: string; slotKey: string },
): Promise<CardEstimate> {
  const loaded = await loadProjectBoard(maker, input.projectId);
  if (!loaded) throw new QueueRefusal("not-in-plan", "project not found");
  return priceSetting(
    maker,
    loaded,
    { destinationId: input.destinationId, slotKey: input.slotKey },
    await settingPricing(maker),
  );
}

// What the setting of each of these frames costs, or why the queue would
// refuse it, by the frame's card id and each on its own (sceneQuotes), from a
// board already loaded under this maker.
export async function settingQuotes(
  maker: MakerRef,
  loaded: LoadedBoard | null,
  refs: SlotRef[],
): Promise<Record<string, SceneQuote>> {
  if (!loaded || refs.length === 0) return {};
  const pricing = await settingPricing(maker);
  const quotes: Record<string, SceneQuote> = {};
  for (const ref of refs) {
    const frameId = slotCardId(ref.destinationId, ref.slotKey);
    try {
      const { typicalMicros, maxMicros } = await priceSetting(
        maker,
        loaded,
        ref,
        pricing,
      );
      quotes[frameId] = { typicalMicros, maxMicros };
    } catch (error) {
      if (!(error instanceof QueueRefusal)) throw error;
      quotes[frameId] = quoteRefusal(frameId, error);
    }
  }
  return quotes;
}

// What a frame's setting costs, as its button shows it.
export async function estimateSetting(
  maker: MakerRef,
  input: { projectId: string; destinationId: string; slotKey: string },
): Promise<CardEstimate> {
  return settingEstimate(maker, input);
}

// Queue one frame's setting, alone, as a batch of one, at no more than the
// price the maker was shown and only while the frame is as their page had it;
// the queue refuses a frame's take here.
export async function enqueueSetting(
  maker: MakerRef,
  input: {
    projectId: string;
    destinationId: string;
    slotKey: string;
    shownMaxMicros: number;
  } & SettingPage,
): Promise<{ batchId: string; queued: number; skipped: string[] }> {
  const result = await settingEstimate(maker, input)
    .then((estimate) =>
      enqueueBatch({
        makerId: maker.id,
        projectId: input.projectId,
        mode: providerMode(),
        model: `${batchLabel(batchModelOf(estimate.request))} ×1`,
        jobs: [
          {
            cardId: estimate.cardId,
            request: estimate.request,
            estimateMicros: estimate.maxMicros,
            next: estimate.next,
            seen: { mounts: input.mounts, ended: input.ended },
          },
        ],
        shownMaxMicros: input.shownMaxMicros,
        memberId: maker.member?.id ?? null,
      }),
    )
    .catch(async (error) => {
      throw await inMembersWords(maker, error);
    });
  ensureGenerationWorker()?.wake();
  return result;
}

const globalForWorker = globalThis as unknown as {
  kilnGenerationWorker?: Worker;
  kilnGenerationWorkerCode?: string;
};

// One token per evaluation of this module. The worker outlives a code reload
// (a globalThis singleton; dev HMR re-evaluates modules, never the running
// worker), so it would keep running the old code. The next enqueue under new
// code stops it — it takes no new job and finishes the ones it holds — and
// starts one with the current code. (Instrumentation evaluates its own copy,
// so the first enqueue after a start restarts it once; harmless.)
const WORKER_CODE = randomUUID();

// The process's worker (started from instrumentation, or lazily on the first
// enqueue), always running this code. null without a database.
export function ensureGenerationWorker(): Worker | null {
  if (!hasDatabase()) return null;
  const running = globalForWorker.kilnGenerationWorker;
  if (running && globalForWorker.kilnGenerationWorkerCode !== WORKER_CODE) {
    running.stop();
    globalForWorker.kilnGenerationWorker = undefined;
    console.info(
      "[kiln queue] the generation worker restarted with the current code",
    );
  }
  if (!globalForWorker.kilnGenerationWorker) {
    const worker = createWorker({
      mode: providerMode(),
      asMaker: withStarterKeys,
      keyInReach: hasProviderKey,
      keyId: providerKeyId,
      concurrency: env.KILN_GENERATION_CONCURRENCY,
      leaseSec: 120,
      renewMs: 30_000,
      sweepMs: 20_000,
      callTimeoutMs: 180_000,
      claimJobs,
      renewLease,
      markCallStarted,
      recordCost,
      // A setting may leave a mount waiting as it lands.
      completeJob: async (...landing) => {
        const landed = await completeJob(...landing);
        if (landed) ensureMountWorker()?.wake();
        return landed;
      },
      failJob,
      requeueExpired,
      fallBack: fallBackJob,
      runnable: runnableEntry,
      overCap: async (makerId) => {
        const b = await budget(makerId);
        return b.spentMicros >= b.capMicros;
      },
      provider: (id) => getImageProvider(id),
      videoProvider: (id) => getVideoProvider(id),
      storeAsset,
      checkTake: (job, request, take) => checkProjectTake(job, request, take),
      markSetting: (request, setting) =>
        markSetting(request.marker, setting, { storeAsset }),
      lookAtScene: async (model, url, beforeCall) => {
        const seen = await getVisionProvider(model.provider).lookAtScene(
          { assetUrl: url },
          { model: model.model, effort: "low", beforeCall },
        );
        return { answer: seen.value, model: seen.model, usage: seen.usage };
      },
      log: (message, error) =>
        console.warn(`[kiln queue] ${message}`, error ?? ""),
    });
    globalForWorker.kilnGenerationWorker = worker;
    globalForWorker.kilnGenerationWorkerCode = WORKER_CODE;
    process.once("SIGTERM", () => worker.stop());
    worker.wake();
  }
  return globalForWorker.kilnGenerationWorker;
}
