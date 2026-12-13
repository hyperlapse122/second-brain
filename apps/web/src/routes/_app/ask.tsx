import { createFileRoute } from "@tanstack/react-router";
import { searchSchema, str } from "@/lib/search";
import { PageHeader } from "@/components/page-header";
import { AskChat } from "@/components/ask/ask-chat";

export const Route = createFileRoute("/_app/ask")({
  validateSearch: searchSchema<{ q: string }>({ q: str }),
  head: () => ({ meta: [{ title: "묻기 · 세컨드 브레인" }] }),
  component: AskPage,
});

function AskPage() {
  const { q } = Route.useSearch();
  return (
    <div className="flex h-dvh flex-col">
      <PageHeader title="묻기" description="노트를 근거로 답해요" />
      <AskChat initialQuestion={q} />
    </div>
  );
}
