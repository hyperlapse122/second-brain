import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface RadioCardOption<T extends string> {
  value: T;
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
}

/**
 * A single choice shown as cards. Each card is a native radio under its label, so arrow keys, focus and form
 * semantics come from the browser. `list` stacks full-width rows; `tiles` goes two columns from the `sm` breakpoint.
 */
export function RadioCards<T extends string>({
  label,
  value,
  onChange,
  options,
  layout = "list",
  className,
}: {
  label: string;
  value: T | null;
  onChange: (value: T) => void;
  options: ReadonlyArray<RadioCardOption<T>>;
  layout?: "list" | "tiles";
  className?: string;
}) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className={cn("grid gap-2", layout === "tiles" && "sm:grid-cols-2", className)}>
      {options.map((option) => (
        <label
          key={option.value}
          className={cn(
            "group/radio-card flex cursor-pointer gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-muted/50",
            "has-checked:border-primary/40 has-checked:bg-primary/5 has-focus-visible:border-ring has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
          )}
        >
          <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className="sr-only" />
          {option.icon ? <span className="mt-0.5 shrink-0 text-muted-foreground group-has-checked/radio-card:text-foreground [&_svg]:size-4">{option.icon}</span> : null}
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="text-sm font-medium">{option.title}</span>
            {option.description ? <span className="text-sm leading-snug text-muted-foreground">{option.description}</span> : null}
          </span>
          <span
            aria-hidden="true"
            className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-input group-has-checked/radio-card:border-primary group-has-checked/radio-card:bg-primary"
          >
            <span className="size-1.5 rounded-full bg-primary-foreground opacity-0 group-has-checked/radio-card:opacity-100" />
          </span>
        </label>
      ))}
    </div>
  );
}
