import { FileTextIcon, FolderIcon } from "lucide-react";
import { WsDot } from "@/components/ws-dot";
import { mentionOptionId, type MentionItem, type MentionKind } from "@/lib/mention";
import { cn } from "@/lib/utils";
import type { UseMentionResult } from "./use-mention";

const GROUP_LABEL: Record<MentionKind, string> = { workspace: "워크스페이스", container: "PARA", note: "노트" };

/** Keeps the highlighted row inside the menu's own scroll box. Never moves the page. */
function revealRow(row: HTMLElement) {
  const list = row.closest("[role=listbox]");
  if (!(list instanceof HTMLElement)) return;
  const bottom = row.offsetTop + row.offsetHeight;
  if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
}

function KindIcon({ item }: { item: MentionItem }) {
  if (item.kind === "workspace") return <WsDot color={item.color} className="size-2" />;
  if (item.kind === "container") return <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  return <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

/**
 * The list the field's `aria-activedescendant` points into, placed against the nearest positioned ancestor. The hook
 * owns the rows' state, so nothing here moves focus. `onMouseDown` keeps the caret in the field, since a focus-taking
 * popup would blur a half-written sentence.
 */
export function MentionMenu({ mention, placement = "below" }: { mention: UseMentionResult; placement?: "above" | "below" }) {
  if (!mention.open) return null;
  const { groups, activeIndex, activeOptionId, listboxId } = mention;
  // Rows are numbered across the groups, so one index addresses the whole list.
  let offset = 0;
  const sections = groups.map((group) => {
    const first = offset;
    offset += group.items.length;
    return { group, first };
  });

  return (
    <div
      className={cn(
        "absolute inset-x-0 z-20 overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10",
        placement === "above" ? "bottom-full mb-1" : "top-full mt-1",
      )}
    >
      {sections.length === 0 ? (
        <p role="status" className="px-3 py-3 text-center text-xs text-muted-foreground">
          찾는 항목이 없어요
        </p>
      ) : (
        <div role="listbox" id={listboxId} aria-label="멘션 후보" className="max-h-64 overflow-y-auto overscroll-contain p-1">
          {sections.map(({ group, first }) => (
            <div key={group.kind} role="group" aria-label={GROUP_LABEL[group.kind]} className="[&:not(:first-child)]:mt-1">
              <div aria-hidden="true" className="px-2 pt-1 pb-0.5 text-[0.6875rem] font-medium text-muted-foreground">
                {GROUP_LABEL[group.kind]}
              </div>
              {group.items.map((item, index) => {
                const optionId = mentionOptionId(listboxId, first + index);
                return (
                  <div
                    key={`${item.kind}:${item.id}`}
                    id={optionId}
                    role="option"
                    aria-selected={activeIndex === first + index}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => mention.setActiveIndex(first + index)}
                    onClick={() => mention.pick(item)}
                    ref={(node) => {
                      if (node && optionId === activeOptionId) revealRow(node);
                    }}
                    className={cn(
                      "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                      activeIndex === first + index && "bg-accent text-accent-foreground",
                    )}
                  >
                    <KindIcon item={item} />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.detail ? <span className="shrink-0 text-xs text-muted-foreground">{item.detail}</span> : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
