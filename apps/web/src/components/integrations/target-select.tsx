import { useQuery } from "@tanstack/react-query";
import { containersQuery, workspacesQuery } from "@/lib/queries";

export const nativeSelectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

export interface Target {
  workspaceId: string | null;
  containerId: string | null;
}

export function TargetSelect({ value, onChange, allowDefault = false }: { value: Target; onChange: (next: Target) => void; allowDefault?: boolean }) {
  const workspaces = useQuery(workspacesQuery());
  const containers = useQuery({ ...containersQuery({ workspace: value.workspaceId ?? undefined, status: "active" }), enabled: Boolean(value.workspaceId) });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1.5 text-sm">
        워크스페이스
        <select
          className={nativeSelectClass}
          value={value.workspaceId ?? ""}
          onChange={(e) => onChange({ workspaceId: e.target.value || null, containerId: null })}
        >
          {allowDefault ? <option value="">기본 워크스페이스</option> : <option value="" disabled>선택</option>}
          {workspaces.data?.filter((w) => w.status === "active").map((w) => (
            <option key={w.id} value={w.id}>{w.name}</option>
          ))}
        </select>
      </label>
      <label className="grid gap-1.5 text-sm">
        컨테이너
        <select
          className={nativeSelectClass}
          disabled={!value.workspaceId}
          value={value.containerId ?? ""}
          onChange={(e) => onChange({ ...value, containerId: e.target.value || null })}
        >
          <option value="">Inbox</option>
          {containers.data?.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </label>
    </div>
  );
}
