import Link from "next/link";
import { SignOutButton } from "@/components/account/sign-out-button";
import {
  ChatCircleIcon,
  PaletteIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  StorefrontIcon,
} from "@/components/ui/icons";
import { cn } from "@/lib/utils";

// Header for the project pages: the wordmark (the maker's projects), the chat, the
// studio, Shops, Settings, a "New project" entry and the account. Same chrome as the
// studio header. On a project the chat opens beside its board (`chatHref`).
export function ProjectsHeader({
  children,
  chatHref = "/chat",
  pinned = false,
}: {
  children?: React.ReactNode;
  chatHref?: string;
  // Stays at the top on a wide screen, so a column pinned beside the page
  // (the project's chat) fits under it whether the page is scrolled or not.
  pinned?: boolean;
}) {
  return (
    <header
      data-pinned={pinned || undefined}
      className={cn(
        "flex h-(--projects-header) items-center justify-between border-b border-border-soft bg-card/70 px-6 backdrop-blur-md sm:px-8",
        pinned && "lg:sticky lg:top-0 lg:z-30",
      )}
    >
      <div className="flex items-center gap-5">
        <Link
          href="/projects"
          className="font-serif text-2xl italic leading-none text-foreground"
          style={{ fontVariationSettings: "'opsz' 144" }}
        >
          kiln<span className="text-primary">.</span>
        </Link>
        {children}
      </div>
      <div className="flex items-center gap-1 sm:gap-2">
        <Link
          href={chatHref}
          scroll={false}
          aria-label="Chat"
          data-testid="header-chat"
          className="inline-flex h-7 items-center gap-1 rounded-field px-2.5 font-sans text-[0.8rem] font-semibold text-on-surface-mid transition-colors hover:text-foreground"
        >
          <ChatCircleIcon className="size-4 sm:hidden" />
          <span className="hidden sm:inline">Chat</span>
        </Link>
        <Link
          href="/studio"
          aria-label="Studio"
          className="inline-flex h-7 items-center gap-1 rounded-field px-2.5 font-sans text-[0.8rem] font-semibold text-on-surface-mid transition-colors hover:text-foreground"
        >
          <PaletteIcon className="size-4 sm:hidden" />
          <span className="hidden sm:inline">Studio</span>
        </Link>
        <Link
          href="/shops"
          aria-label="Shops"
          className="inline-flex h-7 items-center gap-1 rounded-field px-2.5 font-sans text-[0.8rem] font-semibold text-on-surface-mid transition-colors hover:text-foreground"
        >
          <StorefrontIcon className="size-4 sm:hidden" />
          <span className="hidden sm:inline">Shops</span>
        </Link>
        <Link
          href="/settings"
          aria-label="Settings"
          className="inline-flex h-7 items-center gap-1 rounded-field px-2.5 font-sans text-[0.8rem] font-semibold text-on-surface-mid transition-colors hover:text-foreground"
        >
          <SlidersHorizontalIcon className="size-4 sm:hidden" />
          <span className="hidden sm:inline">Settings</span>
        </Link>
        <Link
          href="/projects/new"
          aria-label="New project"
          className="inline-flex h-7 items-center gap-1 rounded-field bg-primary px-2.5 font-sans text-[0.8rem] font-semibold text-primary-foreground shadow-button transition-colors hover:bg-primary/85"
        >
          <PlusIcon className="size-4 min-[400px]:hidden" />
          <span className="hidden min-[400px]:inline">New project</span>
        </Link>
        <SignOutButton />
      </div>
    </header>
  );
}
