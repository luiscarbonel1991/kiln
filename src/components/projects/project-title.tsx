"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { renameProjectAction } from "@/app/actions/project";
import { Button } from "@/components/ui/button";
import { PencilSimpleIcon, Spinner } from "@/components/ui/icons";

const TITLE =
  "font-serif text-[1.5rem] font-semibold leading-tight studio:text-[1.625rem] text-foreground";

// The board's title, renamed in place: Enter saves, Escape leaves it as it was.
export function ProjectTitle({
  projectId,
  name,
}: {
  projectId: string;
  name: string;
}) {
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming) inputRef.current?.select();
  }, [renaming]);

  const save = () => {
    const value = draft.trim();
    if (!value) return;
    if (value === name) {
      setRenaming(false);
      return;
    }
    startTransition(async () => {
      setError(null);
      try {
        await renameProjectAction(projectId, value);
        setRenaming(false);
        router.refresh();
      } catch {
        setError("The name could not be saved. Try again.");
      }
    });
  };

  if (!renaming) {
    return (
      <div className="group/title flex min-w-0 items-center gap-1">
        <h1
          className={`${TITLE} min-w-0 studio:truncate`}
          title={name}
          style={{ fontVariationSettings: "'opsz' 144" }}
        >
          {name}
        </h1>
        <button
          type="button"
          onClick={() => {
            setDraft(name);
            setRenaming(true);
          }}
          aria-label="Rename project"
          data-testid="project-rename"
          className="flex size-7 items-center justify-center rounded-pill text-on-surface-dim transition hover:bg-secondary hover:text-foreground"
        >
          <PencilSimpleIcon className="size-3.5" />
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          value={draft}
          maxLength={80}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
            if (e.key === "Escape") setRenaming(false);
          }}
          aria-label="Project name"
          data-testid="project-name"
          className={`${TITLE} w-full max-w-[32rem] rounded-field border border-border-soft bg-card px-3 py-1 outline-none focus:border-primary`}
          style={{ fontVariationSettings: "'opsz' 144" }}
        />
        <Button
          size="sm"
          data-testid="project-rename-save"
          onClick={save}
          disabled={pending || draft.trim().length === 0}
        >
          {pending ? <Spinner /> : null}
          Save
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-testid="project-rename-cancel"
          onClick={() => setRenaming(false)}
        >
          Cancel
        </Button>
      </div>
      {error ? (
        <p className="font-mono text-[0.7rem] text-fail">{error}</p>
      ) : null}
    </div>
  );
}
