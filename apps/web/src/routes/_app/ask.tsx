import { createFileRoute } from "@tanstack/react-router";
import { HistoryIcon, PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { AskChat } from "@/components/ask/ask-chat";
import { AskHistory, newThreadSearch } from "@/components/ask/ask-history";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { searchSchema, str } from "@/lib/search";

export const Route = createFileRoute("/_app/ask")({
  validateSearch: searchSchema<{ q: string; thread: string }>({ q: str, thread: str }),
  head: () => ({ meta: [{ title: "묻기 · 세컨드 브레인" }] }),
  component: AskPage,
});

function AskPage() {
  const { q, thread } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [historyOpen, setHistoryOpen] = useState(false);

  // Always mint a new id when the URL carries none: a mount-time fallback would reopen the first conversation forever.
  // `q` stays until AskChat sends it, so a deep link or the command palette still asks its question in the new thread.
  useEffect(() => {
    if (thread) return;
    void navigate({ search: (prev) => ({ ...prev, thread: crypto.randomUUID() }), replace: true });
  }, [thread, navigate]);

  return (
    <div className="flex h-dvh flex-col">
      <PageHeader
        title="묻기"
        description="노트를 근거로 답해요"
        actions={
          <>
            <Button variant="ghost" size="icon-sm" aria-label="최근 대화" className="md:hidden" onClick={() => setHistoryOpen(true)}>
              <HistoryIcon />
            </Button>
            <Button variant="outline" size="sm" onClick={() => void navigate({ search: newThreadSearch, replace: true })}>
              <PlusIcon data-icon="inline-start" />새 대화
            </Button>
          </>
        }
      />
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-64 shrink-0 overflow-y-auto border-r md:block">
          {thread ? <AskHistory currentId={thread} /> : null}
        </aside>
        {thread ? (
          <AskChat
            key={thread}
            threadId={thread}
            initialQuestion={q}
            onInitialAsked={() => void navigate({ search: (prev) => ({ ...prev, q: undefined }), replace: true })}
          />
        ) : (
          <p className="flex flex-1 items-center justify-center">
            <Spinner />
          </p>
        )}
      </div>

      <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
        <SheetContent side="left" className="gap-0">
          <SheetHeader>
            <SheetTitle>최근 묻기</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {thread ? <AskHistory currentId={thread} onNavigate={() => setHistoryOpen(false)} /> : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
