import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowUpIcon, WandSparklesIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import type { RewriteChanges, RewriteInput } from "@/server/domain/rewrite";
import { rewriteDraftFn } from "@/server/fns/organize";

type Fields<T extends RewriteInput["target"]> = Extract<RewriteInput, { target: T }>["fields"];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The fields to write into the form: each one the model changed, unless the owner edited it while the model worked.
 * Returns how many such edits it kept, so the toast can say so.
 */
function mergeChanges<F extends Record<string, unknown>>(before: F, now: F, changes: { [K in keyof F]: F[K] | null }) {
  const patch: Partial<F> = {};
  let kept = 0;
  for (const key of Object.keys(changes) as (keyof F)[]) {
    const value = changes[key];
    if (value === null || same(value, before[key])) continue;
    if (same(now[key], before[key])) patch[key] = value;
    else kept++;
  }
  return { patch, kept };
}

/** Rewrites an edit form's fields from a natural-language instruction. The form keeps the result unsaved for the owner to check. */
export function AiEditBox<T extends RewriteInput["target"]>({
  target,
  read,
  apply,
  placeholder,
}: {
  target: T;
  read: () => Fields<T>;
  apply: (patch: Partial<Fields<T>>) => void;
  placeholder: string;
}) {
  const [draft, setDraft] = useState("");
  // The owner may save or close the form before the model answers; a late answer must not land in a form nobody sees.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const rewrite = useServerFn(rewriteDraftFn);
  const mutation = useMutation({
    mutationFn: async (instruction: string) => {
      const before = read();
      const changes = (await rewrite({ data: { target, fields: before, instruction } as RewriteInput })) as RewriteChanges<T>;
      return { before, changes };
    },
    onSuccess: ({ before, changes }) => {
      if (!mounted.current) return;
      const { patch, kept } = mergeChanges<Fields<T>>(before, read(), changes as { [K in keyof Fields<T>]: Fields<T>[K] | null });
      if (Object.keys(patch).length === 0 && kept === 0) {
        toast.add({ title: "바꿀 곳을 찾지 못했어요", description: "무엇을 어떻게 바꿀지 조금 더 구체적으로 말해 주세요.", type: "warning" });
        return;
      }
      apply(patch);
      setDraft("");
      toast.add({
        title: "AI가 고쳤어요",
        description: kept > 0 ? "그사이 직접 고친 칸은 그대로 두었어요. 확인한 뒤 저장해 주세요." : "확인한 뒤 저장해 주세요.",
        timeout: 4000,
      });
    },
    onError: (e) => toast.add({ title: "고치지 못했어요", description: e.message, type: "error" }),
  });
  const pending = mutation.isPending;
  const submit = () => {
    const instruction = draft.trim();
    if (instruction && !pending) mutation.mutate(instruction);
  };

  return (
    <InputGroup data-disabled={pending}>
      <InputGroupAddon>{pending ? <Spinner /> : <WandSparklesIcon />}</InputGroupAddon>
      <InputGroupInput
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          // This box sits inside the edit form, so Enter must not submit the form and Escape must not close it.
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
          if (e.key === "Escape") {
            e.stopPropagation();
            e.currentTarget.blur();
          }
        }}
        disabled={pending}
        maxLength={500}
        placeholder={placeholder}
        aria-label="AI에게 고칠 내용 말하기"
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton type="button" size="icon-xs" variant="default" aria-label="AI로 고치기" disabled={!draft.trim() || pending} onClick={submit}>
          <ArrowUpIcon />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
