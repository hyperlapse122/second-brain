import { useQuery } from "@tanstack/react-query";
import { CornerDownLeftIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { MentionMenu } from "@/components/mention/mention-menu";
import { useMention } from "@/components/mention/use-mention";
import { useMentionNotes } from "@/components/mention/use-mention-notes";
import { SimpleSelect } from "@/components/simple-select";
import { WsDot } from "@/components/ws-dot";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { CONTAINER_KIND_LABEL } from "@/lib/labels";
import { mentionLink, type MentionItem } from "@/lib/mention";
import { containerMentionItems, workspaceMentionItems } from "@/lib/mention-candidates";
import { containersQuery } from "@/lib/queries";
import { useCapture } from "@/lib/use-capture";
import { useWorkspaceScope } from "@/lib/workspace";

export function CaptureBox() {
  const { workspaces, wsById, current } = useWorkspaceScope();
  const active = workspaces.filter((w) => w.status === "active");
  const fallback = current ?? active.find((w) => w.id === "ws_personal") ?? active[0];
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [containerId, setContainerId] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const capture = useCapture();
  const wsId = workspaceId ?? fallback?.id ?? null;
  const ws = workspaces.find((w) => w.id === wsId);
  const containers = useQuery({ ...containersQuery({ workspace: wsId ?? undefined, status: "active" }), enabled: Boolean(wsId) });

  const textarea = useRef<HTMLTextAreaElement>(null);
  const allContainers = useQuery(containersQuery({ status: "active" }));
  const noteMentions = useMentionNotes();
  const mentionItems = useMemo(
    () => [
      ...workspaceMentionItems(workspaces),
      ...containerMentionItems((allContainers.data ?? []).filter((c) => wsById.get(c.workspaceId)?.status === "active"), wsById),
      ...noteMentions.items,
    ],
    [workspaces, allContainers.data, wsById, noteMentions.items],
  );
  const mention = useMention({
    inputRef: textarea,
    items: mentionItems,
    pending: noteMentions.pending,
    onValueChange: setContent,
    // A workspace or a container says where the note goes, so it sets the selects and leaves no text behind.
    onPick: (item: MentionItem) => {
      if (item.kind === "note") return mentionLink(item);
      setWorkspaceId(item.kind === "workspace" ? item.id : item.workspaceId!);
      setContainerId(item.kind === "container" ? item.id : null);
      return null;
    },
    onQueryChange: noteMentions.onQueryChange,
    onKeyDown: (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        submit();
      }
    },
  });

  function submit() {
    const text = content.trim();
    if (!text || capture.isPending) return;
    capture.mutate(
      { content: text, workspace: wsId ?? undefined, container: containerId ?? undefined },
      { onSuccess: () => setContent("") },
    );
  }

  return (
    <form
      data-ws-color={ws?.color}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="group/capture rounded-xl border bg-card shadow-[0_1px_2px_oklch(0_0_0/0.04),0_4px_16px_-8px_oklch(0_0_0/0.08)] transition-[border-color,box-shadow] focus-within:border-ws/50 focus-within:shadow-[0_0_0_3px_color-mix(in_oklch,var(--ws)_14%,transparent),0_4px_16px_-8px_oklch(0_0_0/0.1)]"
    >
      <label htmlFor="capture" className="sr-only">
        새 기록
      </label>
      <div className="relative">
        <textarea
          id="capture"
          ref={textarea}
          value={content}
          {...mention.inputProps}
          rows={3}
          placeholder="떠오른 생각, 할 일, 링크… 일단 적어 두세요."
          className="field-sizing-content block max-h-80 min-h-24 w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[0.9375rem] leading-relaxed outline-none placeholder:text-muted-foreground/80"
        />
        <MentionMenu mention={mention} />
      </div>
      <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
        <SimpleSelect
          ariaLabel="워크스페이스"
          value={wsId}
          onChange={(v) => {
            setWorkspaceId(v);
            setContainerId(null);
          }}
          placeholder="워크스페이스"
          options={active.map((w) => ({ value: w.id, label: w.name, icon: <WsDot color={w.color} className="size-2" /> }))}
        />
        <SimpleSelect
          ariaLabel="보관 위치"
          value={containerId}
          onChange={setContainerId}
          placeholder="인박스"
          options={(containers.data ?? []).map((c) => ({ value: c.id, label: `${c.name} · ${CONTAINER_KIND_LABEL[c.kind]}` }))}
        />
        <div className="ml-auto flex items-center gap-2">
          <span className="hidden items-center gap-1 text-xs text-muted-foreground sm:flex">
            <Kbd>⌘</Kbd>
            <Kbd>Enter</Kbd>
          </span>
          <Button type="submit" size="sm" disabled={!content.trim() || capture.isPending}>
            {capture.isPending ? <Spinner data-icon="inline-start" /> : <CornerDownLeftIcon data-icon="inline-start" />}
            기록
          </Button>
        </div>
      </div>
    </form>
  );
}
