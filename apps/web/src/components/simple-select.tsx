import type { ReactNode } from "react";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export interface Option<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

export function SimpleSelect<T extends string>({
  value,
  onChange,
  options,
  placeholder,
  size = "sm",
  className,
  ariaLabel,
  disabled,
}: {
  value: T | null;
  onChange: (value: T | null) => void;
  options: ReadonlyArray<Option<T>>;
  placeholder: string;
  size?: "sm" | "default";
  className?: string;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  const items = [{ value: null, label: placeholder }, ...options.map((o) => ({ value: o.value, label: o.label }))];
  const byValue = new Map(options.map((o) => [o.value, o]));
  return (
    <Select items={items} value={value} onValueChange={(v) => onChange((v as T | null) ?? null)} disabled={disabled}>
      <SelectTrigger size={size} className={className} aria-label={ariaLabel ?? placeholder}>
        <SelectValue>
          {(v: T | null) => {
            const option = v ? byValue.get(v) : undefined;
            return option ? (
              <>
                {option.icon}
                {option.label}
              </>
            ) : (
              <span className="text-muted-foreground">{placeholder}</span>
            );
          }}
        </SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        <SelectGroup>
          <SelectItem value={null}>
            <span className="text-muted-foreground">{placeholder}</span>
          </SelectItem>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.icon}
              {o.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
