"use client";

import { Popover } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// A button that opens a panel beside it: what is looked up now and then (the
// product's reference, a destination's checklist) without a column of its own.
export function PanelButton({
  trigger,
  title,
  align = "start",
  side = "bottom",
  className,
  "data-testid": testId,
  children,
}: {
  trigger: ReactNode;
  // What the panel is, for a screen reader.
  title: string;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
  className?: string;
  "data-testid": string;
  children: ReactNode;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger data-testid={testId} className={className}>
        {trigger}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={title}
          side={side}
          align={align}
          sideOffset={8}
          collisionPadding={16}
          // A control in the panel that led elsewhere moved the focus there:
          // it is not taken back to the button.
          onCloseAutoFocus={(event) => {
            const at = document.activeElement;
            if (at && at !== document.body) event.preventDefault();
          }}
          className={cn(
            "z-50 flex max-h-(--radix-popover-content-available-height) w-[22rem] max-w-[calc(100vw-2rem)] flex-col gap-4 overflow-y-auto rounded-card bg-card p-5 shadow-card ring-1 ring-border",
          )}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// Closes the panel it sits in when its control is pressed.
export function PanelClose({ children }: { children: ReactNode }) {
  return <Popover.Close asChild>{children}</Popover.Close>;
}
