"use client";

import { type ReactNode, useState, useTransition } from "react";
import {
  addReferenceAction,
  moveSlotAction,
  setSlotApprovalAction,
  setSlotOffAction,
} from "@/app/actions/board";
import { deliverAction } from "@/app/actions/deliver";
import {
  exportLabel,
  MOCK_FRAME_LINK,
  MockFrames,
} from "@/components/projects/mock-frames";
import { GoToFrame } from "@/components/projects/project-studio";
import { ACTION } from "@/components/projects/studio-action";
import { Button } from "@/components/ui/button";
import { FilePick } from "@/components/ui/file-pick";
import { ArrowLeftIcon, ArrowRightIcon, Spinner } from "@/components/ui/icons";
import { PanelButton, PanelClose } from "@/components/ui/panel-button";
import type { MockFrame } from "@/domain/mock-take";
import { downloadAsset } from "@/lib/download";
import { plural } from "@/lib/plural";
import { cn } from "@/lib/utils";

export function ApproveButton({
  projectId,
  destinationId,
  slotKey,
  approved,
  second = false,
  tall = false,
}: {
  projectId: string;
  destinationId: string;
  slotKey: string;
  approved: boolean;
  // Another step leads: this one is drawn after it, in outline.
  second?: boolean;
  // As tall as the step's own buttons, on a composed frame.
  tall?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant={approved || second ? "outline" : "default"}
      size="lg"
      className={cn("flex-1 rounded-pill font-semibold", tall && "min-h-11")}
      data-testid={`slot-${destinationId}-${slotKey}-approve`}
      disabled={pending}
      onClick={() =>
        startTransition(() =>
          setSlotApprovalAction({
            projectId,
            destinationId,
            slotKey,
            approved: !approved,
          }),
        )
      }
    >
      {pending ? <Spinner /> : null}
      {approved ? "Undo approval" : "Approve"}
    </Button>
  );
}

// Take a slot out of the deliverable (no generation, not counted) or put it
// back. A scene in the queue refuses until its job is done.
export function SlotSwitch({
  projectId,
  destinationId,
  slotKey,
  off,
}: {
  projectId: string;
  destinationId: string;
  slotKey: string;
  off: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-0.5">
      <Button
        variant={off ? "default" : "ghost"}
        size={off ? "lg" : "sm"}
        className={off ? "rounded-pill px-6 font-semibold" : undefined}
        data-testid={`slot-${destinationId}-${slotKey}-switch`}
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await setSlotOffAction({
              projectId,
              destinationId,
              slotKey,
              off: !off,
            });
            setError(result?.error ?? null);
          })
        }
      >
        {pending ? <Spinner /> : null}
        {off ? "Switch it on" : "Switch off"}
      </Button>
      <span role="alert" className="font-sans text-[0.75rem] text-fail">
        {error}
      </span>
    </span>
  );
}

// One upload makes the product's reference the anchor of every scene: a photo
// of the product, or the plate the maker's own renderer produced.
export function ReferenceUpload({
  projectId,
  testId,
}: {
  projectId: string;
  testId: string;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <FilePick
        size="sm"
        disabled={pending}
        accept="image/png,image/jpeg,image/webp"
        testId={testId}
        className="self-start"
        onFiles={([file]) => {
          const form = new FormData();
          form.set("projectId", projectId);
          form.set("file", file);
          setError(null);
          startTransition(async () => {
            try {
              await addReferenceAction(form);
            } catch {
              setError("The upload failed. PNG, JPEG or WebP up to 15 MB.");
            }
          });
        }}
      >
        {pending ? <Spinner /> : null}
        Add reference image
      </FilePick>
      <p role="alert" className="font-sans text-[0.75rem] text-fail">
        {error}
      </p>
    </div>
  );
}

// Export a destination's deliverable as a zip (every slot switched on, in
// order, at its pixel target) and download it, from a panel with what is in it.
// Ready only when every slot is exact or approved; otherwise it says what is
// missing. The export runs on, and its result is kept, with the panel closed.
export function ExportPanel({
  projectId,
  destinationId,
  destinationName,
  blocker,
  mocks,
  delivered,
  summary,
  children,
}: {
  projectId: string;
  destinationId: string;
  destinationName: string;
  blocker: string | null;
  // The frames in it a mock run made: named here, and sent as named.
  mocks: MockFrame[];
  delivered: boolean;
  // Above the button: how its frames stand.
  summary: ReactNode;
  children: ReactNode;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const deliver = () =>
    startTransition(async () => {
      setMessage(null);
      const result = await deliverAction({
        projectId,
        destinationId,
        mocks: mocks.map((m) => m.key),
      });
      if ("error" in result) {
        setFailed(true);
        setMessage(result.error);
        return;
      }
      try {
        await downloadAsset(result.url, result.filename);
        setFailed(false);
        setMessage(`${plural(result.count, "file")} in ${result.filename}`);
      } catch {
        setFailed(true);
        setMessage("The zip is ready but the download failed.");
      }
    });
  return (
    <>
      <PanelButton
        title={`Export ${destinationName}`}
        align="end"
        data-testid={`export-${destinationId}-open`}
        className={cn(ACTION, failed && "text-fail")}
        trigger={
          pending
            ? "Exporting…"
            : failed
              ? "Export failed"
              : `Export ${destinationName}`
        }
      >
        {summary}
        <MockFrames
          testId={`export-${destinationId}-mocks`}
          mocks={mocks}
          item={(mock) => (
            <PanelClose>
              <GoToFrame
                destinationId={mock.at.destinationId}
                slotKey={mock.at.slotKey}
                testId={`export-${destinationId}-mock-${mock.key}`}
                className={MOCK_FRAME_LINK}
              >
                {mock.label}
              </GoToFrame>
            </PanelClose>
          )}
        />
        <div className="flex flex-col gap-1.5">
          <Button
            variant={delivered || mocks.length > 0 ? "outline" : "default"}
            size="lg"
            className="rounded-pill font-semibold"
            data-testid={`deliver-${destinationId}`}
            disabled={pending || blocker !== null}
            onClick={deliver}
          >
            {pending ? <Spinner /> : null}
            {pending
              ? "Exporting…"
              : exportLabel(destinationName, delivered, mocks.length)}
          </Button>
          <p
            className={cn(
              "font-sans text-[0.78rem] leading-snug",
              failed ? "text-fail" : "text-on-surface-mid",
            )}
          >
            {message ?? blocker}
          </p>
        </div>
        {children}
      </PanelButton>
      {/* Said whether the panel is open or not. */}
      <span aria-live="polite" className="sr-only">
        {message}
      </span>
    </>
  );
}

// The photo order: make a slot the first (the listing's thumbnail: often the
// in-use shot, not the studio hero), or move it one place.
export function SlotOrder({
  projectId,
  destinationId,
  slotKey,
  place,
  last,
  firstLabel,
}: {
  projectId: string;
  destinationId: string;
  slotKey: string;
  place: number;
  last: number;
  firstLabel: string;
}) {
  const [pending, startTransition] = useTransition();
  const move = (to: "first" | "earlier" | "later") =>
    startTransition(() =>
      moveSlotAction({ projectId, destinationId, slotKey, move: to }),
    );
  return (
    <span className="inline-flex items-center gap-0.5">
      {place > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          data-testid={`slot-${destinationId}-${slotKey}-first`}
          disabled={pending}
          onClick={() => move("first")}
        >
          {pending ? <Spinner /> : null}
          {firstLabel}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        aria-label="Move earlier"
        title="Move earlier"
        data-testid={`slot-${destinationId}-${slotKey}-earlier`}
        disabled={pending || place === 0}
        onClick={() => move("earlier")}
      >
        <ArrowLeftIcon />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Move later"
        title="Move later"
        data-testid={`slot-${destinationId}-${slotKey}-later`}
        disabled={pending || place >= last}
        onClick={() => move("later")}
      >
        <ArrowRightIcon />
      </Button>
    </span>
  );
}
