import { cn } from "@/lib/utils";

export function WsDot({ color, className }: { color?: string | null; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-ws-color={color ?? undefined}
      className={cn("inline-block size-2.5 shrink-0 rounded-full bg-ws", !color && "bg-muted-foreground/50", className)}
    />
  );
}

export function WorkspaceScopeList({ ids, wsById }: { ids: string[] | null; wsById: Map<string, { name: string; color: string }> }) {
  if (ids === null) return <span>모든 워크스페이스</span>;
  return ids.map((id) => (
    <span key={id} className="inline-flex items-center gap-1">
      <WsDot color={wsById.get(id)?.color} className="size-1.5" />
      {wsById.get(id)?.name ?? id}
    </span>
  ));
}
