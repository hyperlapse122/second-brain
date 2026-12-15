import { WORKSPACE_COLOR_LABEL, WORKSPACE_COLORS, type WorkspaceColor } from "@/lib/labels";
import { cn } from "@/lib/utils";

export function ColorPicker({ value, onChange }: { value: string; onChange: (c: WorkspaceColor) => void }) {
  return (
    <div role="radiogroup" aria-label="색" className="flex flex-wrap gap-1.5">
      {WORKSPACE_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          aria-label={WORKSPACE_COLOR_LABEL[c]}
          title={WORKSPACE_COLOR_LABEL[c]}
          onClick={() => onChange(c)}
          data-ws-color={c}
          className={cn(
            "grid size-6 place-items-center rounded-full transition-transform active:scale-95",
            value === c ? "ring-2 ring-ws ring-offset-2 ring-offset-background" : "hover:scale-110",
          )}
        >
          <span className="size-4 rounded-full bg-ws" />
        </button>
      ))}
    </div>
  );
}
