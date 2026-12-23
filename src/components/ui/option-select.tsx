"use client";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectItemText,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  // Short, beside the label in the list and under it when chosen: a price.
  detail?: string;
  // A line under the label, in the list alone: what the choice does, or why
  // it cannot run.
  hint?: string;
  // A colour's face, drawn as a dot before its name.
  swatch?: string;
  disabled?: boolean;
}

export interface OptionGroup<V extends string = string> {
  label: string;
  options: SelectOption<V>[];
}

// Radix keeps the empty value for "nothing chosen" and refuses an item with
// it; "None" and "Any" are real choices here, so they travel under this one.
const EMPTY = "__empty__";
const toItem = (value: string) => (value === "" ? EMPTY : value);

const Swatch = ({ face }: { face: string }) => (
  <span
    aria-hidden
    className="size-3 shrink-0 rounded-pill border border-border"
    style={{ background: face }}
  />
);

// One choice from a list, on shadcn's Select: the options as data, in groups
// when they have them. The chosen label is rendered here rather than read from
// the open list, so it is in the server's HTML too.
export function OptionSelect<V extends string>({
  value,
  onChange,
  options,
  groups,
  placeholder,
  size = "sm",
  disabled,
  className,
  "aria-label": ariaLabel,
  "data-testid": testId,
}: {
  value: V;
  onChange: (value: V) => void;
  options?: readonly SelectOption<V>[];
  groups?: readonly OptionGroup<V>[];
  placeholder?: string;
  size?: "sm" | "default";
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  "data-testid": string;
}) {
  const all = [...(options ?? []), ...(groups ?? []).flatMap((g) => g.options)];
  const chosen = all.find((o) => o.value === value);
  const item = (o: SelectOption<V>) => (
    <SelectItem
      key={o.value}
      value={toItem(o.value)}
      textValue={o.label}
      disabled={o.disabled}
      data-testid={`${testId}-option-${o.value || "none"}`}
    >
      {o.swatch ? <Swatch face={o.swatch} /> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <SelectItemText>{o.label}</SelectItemText>
        {o.hint ? (
          <span className="max-w-[19rem] text-[0.72rem] leading-snug text-on-surface-mid">
            {o.hint}
          </span>
        ) : null}
      </span>
      {o.detail ? (
        <span className="shrink-0 pl-3 font-mono text-[0.65rem] text-on-surface-mid">
          {o.detail}
        </span>
      ) : null}
    </SelectItem>
  );
  return (
    <Select
      value={chosen ? toItem(value) : ""}
      onValueChange={(next) => {
        const option = all.find((o) => toItem(o.value) === next);
        if (option) onChange(option.value);
      }}
      disabled={disabled}
    >
      <SelectTrigger
        size={size}
        aria-label={ariaLabel}
        data-testid={testId}
        data-value={value}
        className={className}
      >
        <SelectValue placeholder={placeholder}>
          {chosen ? (
            <span className="flex min-w-0 flex-col">
              <span className="flex min-w-0 items-center gap-1.5">
                {chosen.swatch ? <Swatch face={chosen.swatch} /> : null}
                <span className="truncate">{chosen.label}</span>
              </span>
              {chosen.detail ? (
                <span className="truncate font-mono text-[0.65rem] text-on-surface-mid">
                  {chosen.detail}
                </span>
              ) : null}
            </span>
          ) : (
            <span className="text-on-surface-mid">{placeholder}</span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options?.map(item)}
        {groups?.map((g, i) => (
          <SelectGroup
            key={g.label}
            className={cn(i > 0 && "mt-1 border-t border-border-soft pt-1")}
          >
            <SelectLabel>{g.label}</SelectLabel>
            {g.options.map(item)}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}
