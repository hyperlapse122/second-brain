import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { RefreshCwIcon } from "lucide-react";
import { useRef, useState } from "react";
import { AiEditBox } from "@/components/ai-edit-box";
import { MentionMenu } from "@/components/mention/mention-menu";
import { useMention } from "@/components/mention/use-mention";
import { useMentionNotes } from "@/components/mention/use-mention-notes";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { invalidateNotes, noteQuery } from "@/lib/queries";
import type { getNoteFn } from "@/server/fns/notes";
import { updateNoteFn } from "@/server/fns/notes";
import { mentionLink } from "@/shared/mention-links";

type EditableNote = Pick<Awaited<ReturnType<typeof getNoteFn>>["note"], "id" | "version" | "title" | "content" | "summary" | "highlights">;

const valuesOf = (note: EditableNote) => ({
  title: note.title,
  content: note.content,
  summary: note.summary,
  highlights: note.highlights.join("\n"),
});

/** The body field. A note picked from the `@` menu goes in as a link, and saving the note turns that link into a relation. */
function BodyTextarea({
  id,
  noteId,
  value,
  onValueChange,
  onBlur,
  invalid,
}: {
  id: string;
  noteId: string;
  value: string;
  onValueChange: (value: string) => void;
  onBlur: () => void;
  invalid: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const notes = useMentionNotes({ exclude: noteId });
  const mention = useMention({
    inputRef: ref,
    items: notes.items,
    pending: notes.pending,
    onValueChange,
    onPick: mentionLink,
    onQueryChange: notes.onQueryChange,
  });
  return (
    <div className="relative">
      <Textarea
        id={id}
        ref={ref}
        value={value}
        {...mention.inputProps}
        onBlur={() => {
          mention.inputProps.onBlur();
          onBlur();
        }}
        aria-invalid={invalid || undefined}
        className="field-sizing-content min-h-64 font-mono text-[0.8125rem] leading-relaxed"
      />
      <MentionMenu mention={mention} />
    </div>
  );
}

const isConflict = (error: Error) => /changed since you opened it/i.test(error.message);

export function NoteEditor({ note, onDone }: { note: EditableNote; onDone: () => void }) {
  const qc = useQueryClient();
  const update = useServerFn(updateNoteFn);
  const [defaultValues] = useState(() => valuesOf(note));
  const [baseVersion, setBaseVersion] = useState(note.version);
  const [conflict, setConflict] = useState<{ latest: EditableNote | null } | null>(null);

  const loadLatest = async () => {
    const { note: latest } = await qc.fetchQuery({ ...noteQuery(note.id), staleTime: 0 });
    setBaseVersion(latest.version);
    setConflict({ latest });
  };

  const save = useMutation({
    mutationFn: (patch: { title: string; content: string; summary: string; highlights: string[] }) =>
      update({ data: { id: note.id, expectedVersion: baseVersion, patch } }),
    onSuccess: () => {
      toast.add({ title: "저장했어요", timeout: 2000 });
      onDone();
    },
    onError: (e) => {
      if (!isConflict(e)) {
        toast.add({ title: "저장하지 못했어요", description: e.message, type: "error" });
        return;
      }
      setConflict({ latest: null });
      toast.add({
        title: "다른 곳에서 노트가 바뀌었어요",
        description: "입력한 내용은 그대로 있어요. 최신 버전을 불러와 비교한 뒤 다시 저장하세요.",
        type: "warning",
        timeout: 8000,
        actionProps: { children: "최신 버전 불러오기", onClick: () => void loadLatest() },
      });
    },
    onSettled: () => invalidateNotes(qc, note.id),
  });

  const form = useForm({
    defaultValues,
    onSubmit: async ({ value }) => {
      await save.mutateAsync({
        title: value.title.trim(),
        content: value.content,
        summary: value.summary.trim(),
        highlights: value.highlights.split("\n").map((h) => h.trim()).filter(Boolean),
      });
    },
  });

  const latest = conflict?.latest;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void form.handleSubmit();
      }}
      onKeyDown={(e) => {
        if (e.key === "s" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void form.handleSubmit();
        }
        if (e.key === "Escape") onDone();
      }}
    >
      <FieldGroup>
        {conflict ? (
          <Alert>
            <RefreshCwIcon />
            <AlertTitle>{conflict.latest ? "최신 버전을 불러왔어요" : "다른 곳에서 이 노트가 바뀌었어요"}</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              {conflict.latest ? (
                <>
                  <p>지금 저장하면 최신 버전 위에 내 입력이 저장돼요. 최신 내용을 그대로 쓰려면 바꾸기를 누르세요.</p>
                  <details>
                    <summary className="cursor-pointer text-foreground">최신 본문 보기</summary>
                    <pre className="mt-2 max-h-64 overflow-y-auto rounded-md bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap text-foreground">
                      {conflict.latest.content}
                    </pre>
                  </details>
                </>
              ) : (
                <p>입력한 내용은 그대로 있어요. 최신 버전을 불러와 비교한 뒤 다시 저장하세요.</p>
              )}
            </AlertDescription>
            <AlertAction>
              {latest ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    form.reset(valuesOf(latest));
                    setConflict(null);
                  }}
                >
                  최신 내용으로 바꾸기
                </Button>
              ) : (
                <Button type="button" size="sm" variant="outline" onClick={() => void loadLatest()}>
                  최신 버전 불러오기
                </Button>
              )}
            </AlertAction>
          </Alert>
        ) : null}
        <AiEditBox
          target="note"
          read={() => {
            const { title, summary, highlights, content } = form.state.values;
            return { title, summary, content, highlights: highlights.split("\n").map((h) => h.trim()).filter(Boolean) };
          }}
          apply={(patch) => {
            if (patch.title !== undefined) form.setFieldValue("title", patch.title);
            if (patch.summary !== undefined) form.setFieldValue("summary", patch.summary);
            if (patch.highlights !== undefined) form.setFieldValue("highlights", patch.highlights.join("\n"));
            if (patch.content !== undefined) form.setFieldValue("content", patch.content);
          }}
          placeholder="AI에게 말하기 — 예: 요약을 한 문장으로 줄여 줘"
        />
        <form.Field name="title">
          {(field) => (
            <Field>
              <FieldLabel htmlFor={field.name}>제목</FieldLabel>
              <Input
                id={field.name}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                onBlur={field.handleBlur}
                placeholder="비워 두면 첫 줄이 제목이 돼요"
                className="text-base font-medium"
              />
            </Field>
          )}
        </form.Field>
        <form.Field name="summary">
          {(field) => (
            <Field>
              <FieldLabel htmlFor={field.name}>요약</FieldLabel>
              <Textarea
                id={field.name}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                onBlur={field.handleBlur}
                placeholder="한두 문장으로, 미래의 내가 3초 만에 이해하도록"
                className="min-h-16"
              />
            </Field>
          )}
        </form.Field>
        <form.Field name="highlights">
          {(field) => (
            <Field>
              <FieldLabel htmlFor={field.name}>하이라이트</FieldLabel>
              <Textarea
                id={field.name}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                onBlur={field.handleBlur}
                className="min-h-20"
              />
              <FieldDescription>다시 읽을 가치가 있는 문장을 한 줄에 하나씩.</FieldDescription>
            </Field>
          )}
        </form.Field>
        <form.Field
          name="content"
          validators={{ onChange: ({ value }) => (value.trim() ? undefined : "본문을 비울 수는 없어요.") }}
        >
          {(field) => (
            <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
              <FieldLabel htmlFor={field.name}>본문</FieldLabel>
              <BodyTextarea
                id={field.name}
                noteId={note.id}
                value={field.state.value}
                onValueChange={field.handleChange}
                onBlur={field.handleBlur}
                invalid={field.state.meta.errors.length > 0}
              />
              {field.state.meta.errors.length > 0 ? <FieldError>{String(field.state.meta.errors[0])}</FieldError> : null}
            </Field>
          )}
        </form.Field>
        <form.Subscribe selector={(s) => [s.canSubmit, s.isSubmitting, s.isDirty] as const}>
          {([canSubmit, isSubmitting, isDirty]) => (
            <div className="flex items-center justify-end gap-2">
              <span className="mr-auto text-xs text-muted-foreground">⌘S 저장 · Esc 취소</span>
              <Button type="button" variant="ghost" onClick={onDone}>
                취소
              </Button>
              <Button type="submit" disabled={!canSubmit || !isDirty || isSubmitting}>
                {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
                저장
              </Button>
            </div>
          )}
        </form.Subscribe>
      </FieldGroup>
    </form>
  );
}
