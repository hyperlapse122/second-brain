import { XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

interface RefListProps {
  label: string;
  placeholder: string;
  hint: string;
  /** Shown instead of the hint when `parse` cannot read what was typed. */
  invalidHint: string;
  /** The reference in what the owner pasted, or null. */
  parse: (text: string) => string | null;
  value: string[];
  onChange: (next: string[]) => void;
}

/** A list of references (folders, repositories) the owner adds one at a time by pasting an address or a name. */
export function RefList({ label, placeholder, hint, invalidHint, parse, value, onChange }: RefListProps) {
  const id = useId();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Text that is typed but not added blocks the form: an empty list can mean "everything", so a save must not drop it.
  const type = (next: string) => {
    setText(next);
    input.current?.setCustomValidity(next.trim() ? "추가를 눌러 목록에 넣거나 지워 주세요." : "");
  };
  const add = () => {
    const ref = parse(text);
    setInvalid(ref === null);
    if (!ref) return;
    if (!value.includes(ref)) onChange([...value, ref]);
    type("");
  };

  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex gap-2">
        <Input
          ref={input}
          id={id}
          value={text}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={placeholder}
          autoComplete="off"
          aria-invalid={invalid}
        />
        <Button type="button" variant="outline" onClick={add}>
          추가
        </Button>
      </div>
      <FieldDescription>{invalid ? invalidHint : hint}</FieldDescription>
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {value.map((ref) => (
            <li key={ref} className="inline-flex items-center gap-1 rounded-lg border bg-muted/50 py-0.5 pr-0.5 pl-2.5 font-mono text-xs">
              {ref}
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`${ref} 빼기`} onClick={() => onChange(value.filter((v) => v !== ref))}>
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </Field>
  );
}
