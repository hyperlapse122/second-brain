import { fetchServerSentEvents, useChat, type UIMessage } from "@tanstack/ai-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpIcon, BookmarkPlusIcon, FileTextIcon, SearchIcon, SquareIcon } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { NoteMarkdown } from "@/components/markdown";
import { MentionMenu } from "@/components/mention/mention-menu";
import { useMention } from "@/components/mention/use-mention";
import { useMentionNotes } from "@/components/mention/use-mention-notes";
import { WsDot } from "@/components/ws-dot";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Spinner } from "@/components/ui/spinner";
import { Trace, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { mentionLink } from "@/lib/mention";
import { containerMentionItems, workspaceMentionItems } from "@/lib/mention-candidates";
import { containersQuery } from "@/lib/queries";
import { useCapture } from "@/lib/use-capture";
import { useWorkspaceScope } from "@/lib/workspace";
import { splitMentionLinks, withoutMentionLinks } from "@/shared/mention-links";
import { MemoryChange, isWriteTool, type Approval, type ToolCall } from "./memory-change";

const SUGGESTIONS = ["이번 주에 내가 내린 결정은?", "진행 중인 프로젝트의 다음 할 일 정리해 줘", "최근에 기록한 아이디어 중 이어갈 만한 건?"];

function textOf(message: UIMessage): string {
  return message.parts.map((p) => (p.type === "text" ? p.content : "")).join("");
}

export function AskChat({
  threadId,
  initialQuestion,
  onInitialAsked,
}: {
  threadId: string;
  initialQuestion?: string;
  onInitialAsked?: () => void;
}) {
  const { current, slug, workspaces, wsById } = useWorkspaceScope();
  const { messages, sendMessage, isLoading, isHydrating, error, stop, interrupts, resuming } = useChat({
    connection: fetchServerSentEvents("/api/chat"),
    threadId,
    // The transcript lives in D1: a reload and a second device both hydrate it from the server.
    persistence: true,
    forwardedProps: { workspace: slug },
  });
  const [input, setInput] = useState("");
  const sentInitial = useRef(false);
  const queryClient = useQueryClient();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const allContainers = useQuery(containersQuery({ status: "active" }));
  const noteMentions = useMentionNotes();

  useEffect(() => {
    // Asking before the hydrate lands would post the question into an empty transcript, and a deep link into a
    // thread that already has messages would ask its question a second time.
    if (!initialQuestion || isHydrating || messages.length > 0 || sentInitial.current) return;
    sentInitial.current = true;
    void sendMessage(initialQuestion);
    onInitialAsked?.();
  }, [initialQuestion, isHydrating, messages.length, sendMessage, onInitialAsked]);

  // A run writes the thread and its title, so the list is stale when a send starts and again when it settles.
  const wasLoading = useRef(false);
  useEffect(() => {
    if (wasLoading.current === isLoading) return;
    wasLoading.current = isLoading;
    void queryClient.invalidateQueries({ queryKey: ["ask-threads"] });
  }, [isLoading, queryClient]);

  const approvals = interrupts.filter((i): i is Approval => i.kind === "server-tool-approval");
  const awaitingApproval = approvals.length > 0;

  function submit(text = input) {
    const question = text.trim();
    if (!question || isLoading || isHydrating || awaitingApproval) return;
    void sendMessage(question);
    setInput("");
  }

  const mentionItems = useMemo(
    () => [
      ...workspaceMentionItems(workspaces),
      ...containerMentionItems((allContainers.data ?? []).filter((c) => wsById.get(c.workspaceId)?.status === "active"), wsById),
      ...noteMentions.items,
    ],
    [workspaces, allContainers.data, wsById, noteMentions.items],
  );
  // The pick stays in the question as a link, so the model and a later reload both see what was meant.
  const mention = useMention({
    inputRef: textarea,
    items: mentionItems,
    pending: noteMentions.pending,
    onValueChange: setInput,
    onPick: mentionLink,
    onQueryChange: noteMentions.onQueryChange,
    onKeyDown: (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        submit();
      }
    },
  });

  const target = current ?? workspaces.find((w) => w.id === "ws_personal") ?? workspaces[0];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {isHydrating ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          대화를 불러오는 중…
        </div>
      ) : messages.length === 0 ? (
        <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-6 px-4 pb-10">
          <div className="flex flex-col gap-2">
            <h2 className="text-xl font-semibold">무엇이 궁금하세요?</h2>
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <WsDot color={current?.color} className="size-2" />
              {current ? `${current.name} 워크스페이스의 노트에서만 찾아요.` : "모든 워크스페이스의 노트에서 찾아요."}
            </p>
          </div>
          <ul className="flex flex-col gap-1">
            {SUGGESTIONS.map((s) => (
              <li key={s}>
                <button
                  type="button"
                  onClick={() => submit(s)}
                  className="w-full rounded-lg px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {s}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <MessageScrollerProvider autoScroll>
          <MessageScroller className="flex-1">
            <MessageScrollerViewport>
              <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-8 px-4 py-8">
                {messages.map((message, index) => (
                  <MessageScrollerItem key={message.id} messageId={message.id} scrollAnchor={message.role === "user"}>
                    {message.role === "user" ? (
                      <Message align="end">
                        <MessageContent>
                          <Bubble variant="secondary" align="end">
                            <BubbleContent>
                              <MentionedText text={textOf(message)} />
                            </BubbleContent>
                          </Bubble>
                        </MessageContent>
                      </Message>
                    ) : (
                      <AssistantMessage
                        message={message}
                        question={textOf(messages.slice(0, index).findLast((m) => m.role === "user") ?? message)}
                        streaming={isLoading && index === messages.length - 1}
                        targetWorkspaceId={target?.id}
                        approvals={approvals}
                        resuming={resuming}
                      />
                    )}
                  </MessageScrollerItem>
                ))}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        </MessageScrollerProvider>
      )}

      <div className="mx-auto w-full max-w-3xl px-4 pb-4">
        {error ? (
          <Alert variant="destructive" className="mb-3">
            <AlertTitle>답하지 못했어요</AlertTitle>
            <AlertDescription>
              {/ANTHROPIC_API_KEY/.test(error.message) ? "AI 키가 설정되지 않았어요. 배포 환경의 ANTHROPIC_API_KEY를 확인해 주세요." : error.message}
            </AlertDescription>
          </Alert>
        ) : null}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="relative flex items-end gap-2 rounded-xl border bg-card p-2 shadow-[0_1px_2px_oklch(0_0_0/0.04),0_4px_16px_-8px_oklch(0_0_0/0.08)] focus-within:border-ws/50"
        >
          <label htmlFor="ask-input" className="sr-only">
            질문
          </label>
          <textarea
            id="ask-input"
            ref={textarea}
            value={input}
            {...mention.inputProps}
            rows={1}
            placeholder={isHydrating ? "대화를 불러오는 중…" : awaitingApproval ? "위의 변경 제안에 먼저 답해 주세요" : "노트에게 물어보세요"}
            disabled={isHydrating}
            className="field-sizing-content max-h-40 min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-[0.9375rem] outline-none placeholder:text-muted-foreground"
          />
          <MentionMenu mention={mention} placement="above" />
          {isLoading ? (
            <Button type="button" size="icon" variant="outline" aria-label="멈추기" onClick={stop}>
              <SquareIcon className="fill-current" />
            </Button>
          ) : (
            <Button type="submit" size="icon" aria-label="보내기" disabled={!input.trim() || isHydrating || awaitingApproval}>
              <ArrowUpIcon />
            </Button>
          )}
        </form>
      </div>
    </div>
  );
}

/** A question as the owner wrote it: the links a mention pick wrote show as links, everything else as plain text. */
function MentionedText({ text }: { text: string }) {
  return splitMentionLinks(text).map((part, index) => {
    if (typeof part === "string") return <Fragment key={index}>{part}</Fragment>;
    const { target, label } = part;
    const className = "font-medium underline underline-offset-4";
    if (target.kind === "note") {
      return (
        <Link key={index} to="/notes/$noteId" params={{ noteId: target.noteId }} className={className}>
          {label}
        </Link>
      );
    }
    if (target.kind === "container") {
      return (
        <Link key={index} to="/para/$containerId" params={{ containerId: target.containerId }} className={className}>
          {label}
        </Link>
      );
    }
    return (
      <Link key={index} to="/" search={{ ws: target.slug }} className={className}>
        {label}
      </Link>
    );
  });
}

type Segment = { kind: "text"; text: string } | { kind: "reads"; calls: ToolCall[] } | { kind: "write"; call: ToolCall };

/** Parts in stream order: text, runs of read-tool calls folded into one trace, and one card per proposed write. */
function segmentsOf(message: UIMessage): Segment[] {
  const out: Segment[] = [];
  for (const part of message.parts) {
    const last = out.at(-1);
    if (part.type === "text" && part.content) {
      if (last?.kind === "text") last.text += part.content;
      else out.push({ kind: "text", text: part.content });
    } else if (part.type === "tool-call" && isWriteTool(part)) {
      out.push({ kind: "write", call: part });
    } else if (part.type === "tool-call") {
      if (last?.kind === "reads") last.calls.push(part);
      else out.push({ kind: "reads", calls: [part] });
    }
  }
  return out;
}

function AssistantMessage({
  message,
  question,
  streaming,
  targetWorkspaceId,
  approvals,
  resuming,
}: {
  message: UIMessage;
  question: string;
  streaming: boolean;
  targetWorkspaceId?: string;
  approvals: Approval[];
  resuming: boolean;
}) {
  const capture = useCapture();
  const [saved, setSaved] = useState(false);
  const answer = textOf(message);
  const segments = segmentsOf(message);

  return (
    <Message align="start">
      <MessageContent className="w-full">
        {segments.map((segment, k) => {
          if (segment.kind === "text") return <NoteMarkdown key={k} source={segment.text} />;
          if (segment.kind === "write") {
            return (
              <MemoryChange
                key={segment.call.id}
                part={segment.call}
                approval={approvals.find((a) => a.toolCallId === segment.call.id)}
                resuming={resuming}
                streaming={streaming}
              />
            );
          }
          return (
            <Trace key={k}>
              {segment.calls.map((p) => (
                <TraceLine key={p.id} status={p.output === undefined && streaming ? "running" : undefined}>
                  <TraceIcon>{p.name === "get_note" ? <FileTextIcon /> : <SearchIcon />}</TraceIcon>
                  <TraceTitle>{traceTitle(p)}</TraceTitle>
                </TraceLine>
              ))}
            </Trace>
          );
        })}
        {segments.length === 0 && streaming ? <p className="text-sm text-muted-foreground">생각하는 중…</p> : null}
        {!streaming && answer ? (
          <MessageFooter>
            <Button
              variant="ghost"
              size="xs"
              disabled={saved || capture.isPending}
              onClick={() =>
                capture.mutate(
                  {
                    title: withoutMentionLinks(question).slice(0, 120),
                    content: `${answer}\n\n---\n질문: ${question}`,
                    kind: "output",
                    workspace: targetWorkspaceId,
                    tags: ["ask"],
                  },
                  { onSuccess: () => setSaved(true) },
                )
              }
            >
              <BookmarkPlusIcon data-icon="inline-start" />
              {saved ? "노트로 저장함" : "노트로 저장"}
            </Button>
          </MessageFooter>
        ) : null}
      </MessageContent>
    </Message>
  );
}

function traceTitle(part: ToolCall): string {
  if (part.name === "get_note") {
    if (part.output === undefined) return "노트를 읽는 중";
    return typeof part.output.title === "string" && part.output.title ? `“${part.output.title}” 읽음` : "노트를 읽음";
  }
  const query = safeQuery(part.arguments);
  return query ? `“${query}” 찾아봄` : "노트를 찾는 중";
}

function safeQuery(args: unknown): string {
  try {
    const parsed = typeof args === "string" ? JSON.parse(args) : args;
    return typeof parsed?.query === "string" ? parsed.query : "";
  } catch {
    return "";
  }
}
