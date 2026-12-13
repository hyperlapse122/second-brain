import { fetchServerSentEvents, useChat, type UIMessage } from "@tanstack/ai-react";
import { ArrowUpIcon, BookmarkPlusIcon, SearchIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { NoteMarkdown } from "@/components/markdown";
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
import { Trace, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { useCapture } from "@/lib/use-capture";
import { useWorkspaceScope } from "@/lib/workspace";

const SUGGESTIONS = ["이번 주에 내가 내린 결정은?", "진행 중인 프로젝트의 다음 할 일 정리해 줘", "최근에 기록한 아이디어 중 이어갈 만한 건?"];

function textOf(message: UIMessage): string {
  return message.parts.map((p) => (p.type === "text" ? p.content : "")).join("");
}

export function AskChat({ initialQuestion }: { initialQuestion?: string }) {
  const { current, slug, workspaces } = useWorkspaceScope();
  const [threadId] = useState(() => crypto.randomUUID());
  const { messages, sendMessage, isLoading, error, stop } = useChat({
    connection: fetchServerSentEvents("/api/chat"),
    threadId,
    forwardedProps: { workspace: slug },
  });
  const [input, setInput] = useState("");
  const sentInitial = useRef(false);

  useEffect(() => {
    if (initialQuestion && !sentInitial.current) {
      sentInitial.current = true;
      void sendMessage(initialQuestion);
    }
  }, [initialQuestion, sendMessage]);

  function submit(text = input) {
    const question = text.trim();
    if (!question || isLoading) return;
    void sendMessage(question);
    setInput("");
  }

  const target = current ?? workspaces.find((w) => w.id === "ws_personal") ?? workspaces[0];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {messages.length === 0 ? (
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
                            <BubbleContent>{textOf(message)}</BubbleContent>
                          </Bubble>
                        </MessageContent>
                      </Message>
                    ) : (
                      <AssistantMessage
                        message={message}
                        question={textOf(messages.slice(0, index).findLast((m) => m.role === "user") ?? message)}
                        streaming={isLoading && index === messages.length - 1}
                        targetWorkspaceId={target?.id}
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
          className="flex items-end gap-2 rounded-xl border bg-card p-2 shadow-[0_1px_2px_oklch(0_0_0/0.04),0_4px_16px_-8px_oklch(0_0_0/0.08)] focus-within:border-ws/50"
        >
          <label htmlFor="ask-input" className="sr-only">
            질문
          </label>
          <textarea
            id="ask-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            rows={1}
            placeholder="노트에게 물어보세요"
            className="field-sizing-content max-h-40 min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-[0.9375rem] outline-none placeholder:text-muted-foreground"
          />
          {isLoading ? (
            <Button type="button" size="icon" variant="outline" aria-label="멈추기" onClick={stop}>
              <SquareIcon className="fill-current" />
            </Button>
          ) : (
            <Button type="submit" size="icon" aria-label="보내기" disabled={!input.trim()}>
              <ArrowUpIcon />
            </Button>
          )}
        </form>
      </div>
    </div>
  );
}

function AssistantMessage({
  message,
  question,
  streaming,
  targetWorkspaceId,
}: {
  message: UIMessage;
  question: string;
  streaming: boolean;
  targetWorkspaceId?: string;
}) {
  const capture = useCapture();
  const [saved, setSaved] = useState(false);
  const answer = textOf(message);
  const searches = message.parts.filter((p) => p.type === "tool-call");

  return (
    <Message align="start">
      <MessageContent className="w-full">
        {searches.length > 0 ? (
          <Trace>
            {searches.map((p) => {
              const args = p.type === "tool-call" ? safeQuery(p.arguments) : "";
              return (
                <TraceLine key={p.type === "tool-call" ? p.id : undefined} status={streaming && !answer ? "running" : undefined}>
                  <TraceIcon>
                    <SearchIcon />
                  </TraceIcon>
                  <TraceTitle>{args ? `“${args}” 찾아봄` : "노트를 찾는 중"}</TraceTitle>
                </TraceLine>
              );
            })}
          </Trace>
        ) : null}
        {answer ? <NoteMarkdown source={answer} /> : streaming ? <p className="text-sm text-muted-foreground">생각하는 중…</p> : null}
        {!streaming && answer ? (
          <MessageFooter>
            <Button
              variant="ghost"
              size="xs"
              disabled={saved || capture.isPending}
              onClick={() =>
                capture.mutate(
                  {
                    title: question.slice(0, 120),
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

function safeQuery(args: unknown): string {
  try {
    const parsed = typeof args === "string" ? JSON.parse(args) : args;
    return typeof parsed?.query === "string" ? parsed.query : "";
  } catch {
    return "";
  }
}
