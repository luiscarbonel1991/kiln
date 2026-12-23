"use client";

import { type OptionGroup, OptionSelect } from "@/components/ui/option-select";
import {
  catalogFor,
  DEFAULT_IMAGE_QUALITY,
  DEFAULT_VIDEO_RESOLUTION,
  type ImageQuality,
  type ImageSize,
  type ModelKind,
  modelEntry,
  modelLabel,
  PROVIDER_LABELS,
  type ProviderId,
  type VideoResolution,
} from "@/domain/model-defaults";
import { priceHint } from "@/lib/model-prices";
import type { KeyReach } from "@/lib/provider-key-pick";
import { cn } from "@/lib/utils";

export interface ModelValue {
  provider: ProviderId;
  model: string;
  quality?: ImageQuality;
  resolution?: VideoResolution;
}

// What the picker needs to know of each provider's health (free to read),
// and the offered models its latest key check found it no longer lists.
export interface ProviderNote {
  provider: ProviderId;
  keyPresent: boolean;
  lastError: { message: string } | null;
  // The last error was the provider rejecting the key.
  keyRejected?: boolean;
  unlisted?: { models: string[] } | null;
  // Why no key is in reach, for the owner's words only (a member's notes
  // never carry it), and whether the reader's key was given to them.
  reach?: KeyReach;
  given?: boolean;
}

const PROVIDERS: ProviderId[] = ["openai", "google"];
const modelKey = (m: { provider: string; model: string }) =>
  `${m.provider}/${m.model}`;

function groupNote(note: ProviderNote | undefined): string {
  if (!note) return "";
  if (!note.keyPresent) return ", no API key";
  if (note.keyRejected) return ", key rejected";
  if (note.lastError) return ", last call failed";
  return "";
}

// What the picker lists: the offered models under their provider, each with
// its price at this frame and what its provider has announced. A value Kiln no
// longer offers is listed too, disabled, so the picker still names it.
export function modelGroups({
  kind,
  value,
  notes = [],
  frame,
}: {
  kind: ModelKind;
  value: ModelValue;
  notes?: ProviderNote[];
  frame?: { aspect?: string; size?: ImageSize };
}): OptionGroup[] {
  const catalog = catalogFor(kind);
  const groups = PROVIDERS.flatMap((provider): OptionGroup[] => {
    const models = catalog.filter((m) => m.provider === provider);
    if (models.length === 0) return [];
    const note = notes.find((n) => n.provider === provider);
    return [
      {
        label: `${PROVIDER_LABELS[provider]}${groupNote(note)}`,
        options: models.map((m) => {
          const hint = [
            m.retires ? `Retires ${m.retires}` : null,
            m.deprecated ? `Deprecated ${m.deprecated}` : null,
            note?.unlisted?.models.includes(m.id)
              ? `No longer offered by ${PROVIDER_LABELS[provider]}`
              : null,
          ].filter(Boolean);
          return {
            value: modelKey({ provider: m.provider, model: m.id }),
            label: m.label,
            detail:
              priceHint(
                {
                  provider: m.provider,
                  model: m.id,
                  quality: value.quality,
                  resolution: value.resolution,
                },
                kind,
                frame,
              ) ?? undefined,
            hint: hint.length > 0 ? hint.join(". ") : undefined,
          };
        }),
      },
    ];
  });
  const offered = catalog.some(
    (m) => m.provider === value.provider && m.id === value.model,
  );
  return offered
    ? groups
    : [
        ...groups,
        {
          label: "Pick another",
          options: [
            {
              value: modelKey(value),
              label: modelLabel(value),
              disabled: true,
            },
          ],
        },
      ];
}

// One model choice: the catalog's models of both providers, grouped by
// provider with each one's price, and what prices it — the quality of an
// OpenAI image, the resolution of a video. A model Kiln no longer offers (Sora)
// shows as its label until another is picked; nothing is ever switched on its
// own. Used by Settings → Models, the board's slots and the card editor.
export function ModelChoice({
  kind,
  value,
  onChange,
  notes = [],
  disabled = false,
  className,
  testId = `model-${kind}`,
  label = `${kind} model`,
  frame,
}: {
  kind: ModelKind;
  value: ModelValue;
  onChange: (next: ModelValue) => void;
  notes?: ProviderNote[];
  disabled?: boolean;
  className?: string;
  testId?: string;
  label?: string;
  // A frame's picker prices each model at that frame's aspect and size.
  frame?: { aspect?: string; size?: ImageSize };
}) {
  const catalog = catalogFor(kind);
  const entry = modelEntry(value);
  const offered = catalog.some(
    (m) => m.provider === value.provider && m.id === value.model,
  );
  const pick = (next: string) => {
    const choice = catalog.find((m) => `${m.provider}/${m.id}` === next);
    if (!choice) return;
    // What prices the new model is carried over when it applies, else
    // cleared (a Gemini image has no quality).
    onChange({
      provider: choice.provider,
      model: choice.id,
      quality: choice.qualities
        ? (value.quality ?? DEFAULT_IMAGE_QUALITY)
        : undefined,
      resolution: choice.seconds
        ? value.resolution && choice.seconds[value.resolution]
          ? value.resolution
          : DEFAULT_VIDEO_RESOLUTION
        : undefined,
    });
  };
  return (
    <div
      className={cn("flex min-w-0 flex-wrap items-center gap-1.5", className)}
    >
      <OptionSelect
        aria-label={label}
        data-testid={testId}
        className="flex-1 basis-40"
        value={modelKey(value)}
        disabled={disabled}
        onChange={pick}
        groups={modelGroups({ kind, value, notes, frame })}
      />
      {entry?.qualities && offered ? (
        <OptionSelect
          aria-label={`${label} quality`}
          data-testid={`${testId}-quality`}
          className="w-auto"
          value={value.quality ?? DEFAULT_IMAGE_QUALITY}
          disabled={disabled}
          onChange={(quality) => onChange({ ...value, quality })}
          options={entry.qualities.map((q) => ({ value: q, label: q }))}
        />
      ) : null}
      {entry?.seconds && offered ? (
        <OptionSelect
          aria-label={`${label} resolution`}
          data-testid={`${testId}-resolution`}
          className="w-auto"
          value={value.resolution ?? DEFAULT_VIDEO_RESOLUTION}
          disabled={disabled}
          onChange={(resolution) => onChange({ ...value, resolution })}
          options={(Object.keys(entry.seconds) as VideoResolution[]).map(
            (r) => ({ value: r, label: r }),
          )}
        />
      ) : null}
    </div>
  );
}
