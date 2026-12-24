"use client";

import { useChat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
} from "ai";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { createChatAction } from "@/app/actions/chat";
import { ChatMessage } from "@/components/chat/chat-parts";
import { sentMessage } from "@/components/chat/chat-request";
import { money, spentLine, textMicros } from "@/components/chat/chat-spend";
import { GenerationPoller } from "@/components/projects/generation-poller";
import { Button } from "@/components/ui/button";
import { ArrowUpIcon, Spinner, StopIcon, XIcon } from "@/components/ui/icons";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { EFFORT_LABELS } from "@/domain/effort";
import { withoutAsk } from "@/lib/ask-frame";
import { cn } from "@/lib/utils";
import type { ChatEstimate, ChatPanelData } from "@/server/chat/chat-view";
import type { KilnMessage } from "@/server/chat/messages";
import type { SpecialistId } from "@/server/chat/specialists";
import type { SessionSpend } from "@/server/generation-repository";

// Kiln's chat: a project's conversation beside its board, or one of the maker's
// own on the Chat page. The maker writes; the agent works through Kiln's tools
// and asks for a click before anything that spends, approves a frame or makes
// the delivery. A conversation is made on the first message; one whose turn is
// still running (after a reload) is read from Kiln until the turn ends.

const SUGGESTIONS = {
  project: [
    "How are the frames?",
    "Generate the waiting scenes",
    "Write the Etsy listing",
  ],
  design: ["What does this design need?", "Vectorize the drawn line art"],
  maker: ["Which projects need me?", "List my products"],
};

type Pending = { text: string; plan: boolean; specialist: SpecialistId };

const NO_RUNS: SessionSpend = { spentMicros: 0, queuedMicros: 0 };

// What the conversation's paid tools spent and hold, read again while a turn
// or the work it queued runs, and once more when it stops.
function useRuns(
  sessionId: string,
  initial: SessionSpend | null,
  busy: boolean,
): SessionSpend | null {
  const [runs, setRuns] = useState(initial);
  const paid = initial !== null;
  const active = busy || (runs?.queuedMicros ?? 0) > 0;
  useEffect(() => {
    if (!paid) return;
    let alive = true;
    const read = async () => {
      const response = await fetch(`/api/chat/${sessionId}/spend`, {
        cache: "no-store",
      }).catch(() => null);
      if (!alive || !response?.ok) return;
      const body = (await response.json()) as { runs: SessionSpend | null };
      setRuns(body.runs);
    };
    void read();
    const timer = active ? setInterval(read, 4_000) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [sessionId, paid, active]);
  return runs;
}

// The mode the chip starts in: the one the last turn ran in, else the
// conversation's own (SVG on a design).
function lastSpecialist(
  messages: KilnMessage[],
  first: SpecialistId,
): SpecialistId {
  for (const message of [...messages].reverse()) {
    if (message.metadata?.specialist) return message.metadata.specialist;
  }
  return first;
}

export interface ChatAsk {
  // What the message starts with: the frame's name.
  about: string;
  // A question to send as it is, or to write over; empty for none.
  question: string;
  // Who answers it best.
  specialist?: SpecialistId;
}

// A reply with an idea for a scene: its card reads where the scene stands from
// the page.
const suggests = (message: KilnMessage): boolean =>
  message.parts.some((part) => part.type === "tool-suggest_tuning");

// The projects with a suggested scene's take on its way.
const takesToFollow = (views: ChatPanelData["suggestions"]) => [
  ...new Map(
    Object.values(views).flatMap(({ making }) =>
      making ? [[making.projectId, making] as const] : [],
    ),
  ).values(),
];

export function ChatPanel({
  data,
  projectId,
  title,
  closeHref,
  onSession,
  ask,
}: {
  data: ChatPanelData;
  projectId?: string;
  title: string;
  closeHref?: string;
  onSession?: (id: string) => void;
  // A frame the maker asks about: the message starts by naming it.
  ask?: ChatAsk;
}) {
  const [sessionId, setSessionId] = useState(data.sessionId);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [specialist, setSpecialist] = useState<SpecialistId>(() =>
    lastSpecialist(data.messages, data.firstSpecialist),
  );
  const [starting, startTransition] = useTransition();
  const router = useRouter();
  // A question is asked once: sent, it leaves the box and the address, so the
  // same scene can be asked about again.
  const [answered, setAnswered] = useState<string | null>(null);
  if (answered !== null && !ask) setAnswered(null);
  const asking = ask?.about === answered ? undefined : ask;
  const onAsked = () => {
    if (!asking) return;
    setAnswered(asking.about);
    router.replace(withoutAsk(window.location.href), { scroll: false });
  };
  const making = projectId ? [] : takesToFollow(data.suggestions);
  const fresh = sessionId === null;
  const firstSent = useCallback(() => setPending(null), []);

  const start = (first: Pending) =>
    startTransition(async () => {
      setError(null);
      const made = await createChatAction(projectId ? { projectId } : {});
      if ("error" in made) {
        setError(made.error);
        return;
      }
      setPending(first);
      setSessionId(made.id);
      onSession?.(made.id);
    });

  return (
    <section
      className="flex h-full min-h-0 flex-col bg-card"
      data-testid="chat-panel"
      aria-label="Chat"
    >
      {/* A project's page follows its own takes; the Chat page, these. */}
      {making.map((state) => (
        <GenerationPoller key={state.projectId} {...state} active />
      ))}
      <header className="flex items-start justify-between gap-3 border-b border-border-soft px-4 py-3">
        <div className="min-w-0">
          <div className="font-sans text-[0.6rem] font-bold tracking-[0.18em] text-prov-brand uppercase">
            Chat
          </div>
          <div
            className="truncate font-serif text-base text-foreground"
            style={{ fontVariationSettings: "'opsz' 40" }}
          >
            {title}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!fresh ? (
            <Button
              variant="secondary"
              size="sm"
              data-testid="chat-new"
              onClick={() => {
                setPending(null);
                setSessionId(null);
              }}
            >
              New chat
            </Button>
          ) : null}
          {closeHref ? (
            <Link
              href={closeHref}
              scroll={false}
              aria-label="Close the chat"
              data-testid="chat-close"
              className="inline-flex size-7 items-center justify-center rounded-field text-on-surface-mid transition-colors hover:text-foreground"
            >
              <XIcon className="size-4" />
            </Link>
          ) : null}
        </div>
      </header>
      {sessionId ? (
        <Conversation
          ask={asking}
          onAsked={onAsked}
          key={sessionId}
          sessionId={sessionId}
          initial={sessionId === data.sessionId ? data.messages : []}
          running={sessionId === data.sessionId && data.running}
          estimates={data.estimates}
          toolTitles={data.toolTitles}
          first={pending}
          onFirstSent={firstSent}
          refreshBoard={projectId !== undefined}
          specialists={data.specialists}
          specialist={specialist}
          onSpecialist={setSpecialist}
          lessons={data.lessons}
          suggestions={data.suggestions}
          runs={
            sessionId === data.sessionId
              ? data.runs
              : data.runs === null
                ? null
                : NO_RUNS
          }
        />
      ) : (
        <>
          <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
            <p
              className="font-serif text-lg text-foreground"
              style={{ fontVariationSettings: "'opsz' 40" }}
            >
              Ask Kiln to do the work.
            </p>
            <p className="max-w-[260px] font-sans text-[0.78rem] text-on-surface-mid">
              It reads and plans on its own, and asks you before anything that
              spends, approves or delivers.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {SUGGESTIONS[
                data.design ? "design" : projectId ? "project" : "maker"
              ].map((s, i) => (
                <button
                  key={s}
                  type="button"
                  disabled={starting}
                  data-testid={`chat-suggestion-${i + 1}`}
                  onClick={() => start({ text: s, plan: false, specialist })}
                  className="rounded-pill border border-border-soft bg-secondary px-3 py-1 font-sans text-xs text-on-surface-mid transition-colors hover:border-primary"
                >
                  {s}
                </button>
              ))}
            </div>
            {error ? (
              <p className="font-sans text-[0.75rem] text-fail">{error}</p>
            ) : null}
          </div>
          <Composer
            estimates={data.estimates}
            busy={starting}
            ask={asking}
            specialists={data.specialists}
            specialist={specialist}
            onSpecialist={setSpecialist}
            onSend={(text, plan) => {
              start({ text, plan, specialist });
              onAsked();
            }}
          />
        </>
      )}
    </section>
  );
}

function Conversation({
  sessionId,
  initial,
  running,
  estimates,
  toolTitles,
  first,
  onFirstSent,
  refreshBoard,
  ask,
  onAsked,
  specialists,
  specialist,
  onSpecialist,
  lessons,
  suggestions,
  runs: initialRuns,
}: {
  sessionId: string;
  initial: KilnMessage[];
  running: boolean;
  estimates: ChatPanelData["estimates"];
  toolTitles: Record<string, string>;
  first: Pending | null;
  onFirstSent: () => void;
  refreshBoard: boolean;
  specialists: ChatPanelData["specialists"];
  specialist: SpecialistId;
  onSpecialist: (id: SpecialistId) => void;
  lessons: ChatPanelData["lessons"];
  suggestions: ChatPanelData["suggestions"];
  runs: SessionSpend | null;
  ask?: ChatAsk;
  onAsked: () => void;
}) {
  const router = useRouter();
  const plan = useRef(false);
  const mode = useRef(specialist);
  mode.current = specialist;
  const transport = useMemo(
    () =>
      new DefaultChatTransport<KilnMessage>({
        api: "/api/chat",
        // A yes or no to a waiting call continues in the mode that asked.
        prepareSendMessagesRequest: ({ id, messages }) => {
          const last = messages.at(-1);
          return {
            body: {
              sessionId: id,
              message: last && sentMessage(last),
              plan: plan.current,
              specialist:
                last?.role === "assistant"
                  ? (last.metadata?.specialist ?? mode.current)
                  : mode.current,
            },
          };
        },
      }),
    [],
  );
  const {
    messages,
    sendMessage,
    status,
    stop,
    error,
    clearError,
    setMessages,
    addToolApprovalResponse,
  } = useChat<KilnMessage>({
    id: sessionId,
    messages: initial,
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onFinish: ({ message }) => {
      if (refreshBoard || suggests(message)) router.refresh();
    },
  });

  // A turn that was running before this page loaded: read the stored
  // conversation until it ends.
  const [catchingUp, setCatchingUp] = useState(running);
  useEffect(() => {
    if (!catchingUp) return;
    let alive = true;
    const read = async () => {
      const response = await fetch(`/api/chat/${sessionId}`, {
        cache: "no-store",
      }).catch(() => null);
      if (!alive || !response?.ok) return;
      const chat = (await response.json()) as {
        running: boolean;
        messages: KilnMessage[];
      };
      setMessages(chat.messages);
      if (!chat.running) {
        setCatchingUp(false);
        const last = chat.messages.at(-1);
        if (refreshBoard || (last && suggests(last))) router.refresh();
      }
    };
    void read();
    const timer = setInterval(read, 2_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [catchingUp, sessionId, setMessages, refreshBoard, router]);

  // The message that made the conversation, sent once it is open, then
  // cleared, so a remount never sends it again (a timer, so a remount in
  // development does not lose it either).
  useEffect(() => {
    if (!first) return;
    const timer = setTimeout(() => {
      onFirstSent();
      plan.current = first.plan;
      mode.current = first.specialist;
      void sendMessage({ text: first.text });
    }, 0);
    return () => clearTimeout(timer);
  }, [first, onFirstSent, sendMessage]);

  const working = status === "submitted" || status === "streaming";
  const busy = working || catchingUp;
  const runs = useRuns(sessionId, initialRuns, busy);

  // A page refresh (the board's, when a batch ends) brings what Kiln stored
  // since, such as its notice: taken in while no turn runs.
  useEffect(() => {
    if (busy || initial.length === 0) return;
    const known = new Set(messages.map((m) => m.id));
    if (initial.some((m) => !known.has(m.id))) setMessages(initial);
  }, [initial, busy, messages, setMessages]);

  const stopTurn = async () => {
    await fetch(`/api/chat/${sessionId}/stop`, { method: "POST" }).catch(
      () => null,
    );
    stop();
    setCatchingUp(true);
  };

  return (
    <>
      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        <MessageScroller className="flex-1">
          <MessageScrollerViewport aria-label="The conversation">
            <MessageScrollerContent className="gap-4 px-4 py-4">
              {messages.map((message) => (
                <MessageScrollerItem
                  key={message.id}
                  messageId={message.id}
                  scrollAnchor={message.role === "user"}
                >
                  <ChatMessage
                    message={message}
                    messages={messages}
                    toolTitles={toolTitles}
                    busy={busy}
                    specialists={specialists}
                    specialist={specialist}
                    lessons={lessons}
                    suggestions={suggestions}
                    onSwitch={onSpecialist}
                    onAnswer={(id, approved) => {
                      plan.current = false;
                      addToolApprovalResponse({ id, approved });
                    }}
                  />
                </MessageScrollerItem>
              ))}
              {busy ? (
                <div className="flex items-center gap-2 font-mono text-[0.68rem] text-on-surface-dim">
                  <Spinner className="size-3" />
                  {catchingUp ? "a turn is still running" : "working"}
                </div>
              ) : null}
              {error ? (
                <div className="flex items-start justify-between gap-3 rounded-field bg-fail/10 px-3 py-2">
                  <span className="font-sans text-[0.78rem] text-fail">
                    {error.message}
                  </span>
                  <button
                    type="button"
                    data-testid="chat-error-dismiss"
                    className="font-sans text-[0.72rem] font-semibold text-on-surface-mid hover:text-foreground"
                    onClick={clearError}
                  >
                    Dismiss
                  </button>
                </div>
              ) : null}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton data-testid="chat-scroll-end" />
        </MessageScroller>
      </MessageScrollerProvider>
      <Composer
        estimates={estimates}
        busy={busy}
        ask={ask}
        specialists={specialists}
        specialist={specialist}
        onSpecialist={onSpecialist}
        onSend={(text, planned) => {
          plan.current = planned;
          void sendMessage({ text });
          onAsked();
        }}
        onStop={working || catchingUp ? stopTurn : undefined}
        spent={spentLine(textMicros(messages), runs)}
      />
    </>
  );
}

function costLine(estimate: ChatEstimate): string {
  if (estimate.step === null || estimate.turn === null) {
    return "no pinned price on this route";
  }
  const effort =
    estimate.effort === "low" ? "" : `${EFFORT_LABELS[estimate.effort]} · `;
  return `${effort}a step ≈ ${money(estimate.step)} · a turn at most ${money(estimate.turn)}`;
}

function Composer({
  estimates,
  busy,
  specialists,
  specialist,
  onSpecialist,
  onSend,
  onStop,
  spent,
  ask,
}: {
  estimates: ChatPanelData["estimates"];
  busy: boolean;
  specialists: ChatPanelData["specialists"];
  specialist: SpecialistId;
  onSpecialist: (id: SpecialistId) => void;
  onSend: (text: string, plan: boolean) => void;
  onStop?: () => void;
  // What the conversation has spent so far; none before it starts.
  spent?: { line: string; detail: string };
  ask?: ChatAsk;
}) {
  const about = ask?.about ?? "";
  const asked = `${about}${ask?.question ?? ""}`;
  const askedOf = ask?.specialist;
  const [text, setText] = useState(asked);
  const input = useRef<HTMLTextAreaElement>(null);
  // Asked about a frame, the box names it and holds a question, chosen so
  // typing replaces it; another frame's replaces it, never words the maker
  // wrote.
  const named = useRef(asked);
  useEffect(() => {
    const box = input.current;
    if (!asked || !box) return;
    const own = box.value.trim() !== "" && box.value !== named.current;
    named.current = asked;
    if (!own) setText(asked);
    if (askedOf) onSpecialist(askedOf);
    const timer = setTimeout(() => {
      box.focus({ preventScroll: true });
      const end = box.value.length;
      box.setSelectionRange(own ? end : about.length, end);
    }, 0);
    return () => clearTimeout(timer);
  }, [asked, about, askedOf, onSpecialist]);
  const [plan, setPlan] = useState(false);
  const agent = estimates[specialist];
  const estimate = plan ? agent.plan : agent.turn;
  const send = () => {
    const message = text.trim();
    if (!message || busy) return;
    onSend(message, plan);
    setText("");
    setPlan(false);
  };
  return (
    <form
      className="flex flex-col gap-2 border-t border-border-soft px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <fieldset className="m-0 flex items-center gap-1 border-0 p-0">
        <legend className="sr-only">Who works on it</legend>
        {specialists.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-pressed={s.id === specialist}
            title={s.about}
            disabled={busy}
            data-testid={`chat-specialist-${s.id}`}
            onClick={() => onSpecialist(s.id)}
            className={cn(
              "rounded-pill px-2.5 py-0.5 font-sans text-[0.72rem] font-semibold transition-colors disabled:opacity-50",
              s.id === specialist
                ? "bg-primary/10 text-primary"
                : "text-on-surface-mid hover:text-foreground",
            )}
          >
            {s.label}
          </button>
        ))}
      </fieldset>
      <label className="sr-only" htmlFor="chat-input">
        Message Kiln
      </label>
      <Textarea
        ref={input}
        id="chat-input"
        data-testid="chat-input"
        value={text}
        rows={2}
        maxLength={8_000}
        placeholder="Ask Kiln, e.g. generate the waiting scenes"
        className="max-h-40 min-h-12 resize-none rounded-field border-border bg-secondary font-sans text-[0.8125rem] focus-visible:ring-1 focus-visible:ring-ring"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            send();
          }
        }}
      />
      <div className="flex items-center justify-between gap-2">
        <Switch
          checked={plan}
          onChange={setPlan}
          disabled={busy}
          testId="chat-plan"
          label={
            agent.own
              ? "Plan first, on this agent's model"
              : "Plan first, on the deep route"
          }
        >
          Plan first
        </Switch>
        <div className="flex min-w-0 flex-1 flex-col items-end font-mono text-[0.6rem] text-on-surface-dim">
          <span
            className="max-w-full truncate"
            title={estimate.models.join(" → ")}
            data-testid="chat-estimate"
          >
            {costLine(estimate)}
          </span>
          {spent ? (
            <span
              className="max-w-full truncate"
              title={spent.detail}
              data-testid="chat-spent"
            >
              {spent.line}
            </span>
          ) : null}
        </div>
        {onStop ? (
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label="Stop the turn"
            data-testid="chat-stop"
            onClick={onStop}
          >
            <StopIcon weight="fill" className="size-3" />
          </Button>
        ) : (
          <Button
            type="submit"
            size="icon-sm"
            aria-label="Send"
            data-testid="chat-send"
            disabled={busy || !text.trim()}
          >
            <ArrowUpIcon />
          </Button>
        )}
      </div>
    </form>
  );
}
