import { XIcon } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { parseDriveRef, type DriveSource } from "@/shared/drive";

type Picked = Extract<DriveSource, { id: string }>;

const KINDS = [
  { kind: "folder", label: "폴더", placeholder: "폴더 주소 또는 ID", hint: "그 폴더 아래의 모든 파일을 가져와요." },
  { kind: "drive", label: "공유 드라이브", placeholder: "공유 드라이브 주소 또는 ID", hint: "그 드라이브의 모든 파일을 가져와요." },
] as const;

function PickList({ kind, label, placeholder, hint, value, onChange }: (typeof KINDS)[number] & { value: DriveSource[]; onChange: (next: DriveSource[]) => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const picked = value.filter((s): s is Picked => s.kind === kind);

  const add = () => {
    const ref = parseDriveRef(text);
    setInvalid(ref === null);
    if (!ref) return;
    if (!picked.some((s) => s.id === ref)) onChange([...value, { kind, id: ref }]);
    setText("");
  };

  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex gap-2">
        <Input
          id={id}
          value={text}
          onChange={(e) => setText(e.target.value)}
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
      <FieldDescription>{invalid ? "Drive 주소나 ID로 읽을 수 없어요." : hint}</FieldDescription>
      {picked.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {picked.map((s) => (
            <li key={s.id} className="inline-flex items-center gap-1 rounded-lg border bg-muted/50 py-0.5 pr-0.5 pl-2.5 font-mono text-xs">
              {s.id}
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`${s.id} 빼기`} onClick={() => onChange(value.filter((v) => v !== s))}>
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </Field>
  );
}

/** Which Drive files a Google connection mirrors: those shared with the owner, and any folders or shared drives picked by address. */
export function DriveSourcesEditor({ value, onChange }: { value: DriveSource[]; onChange: (next: DriveSource[]) => void }) {
  const shared = value.some((s) => s.kind === "shared");
  return (
    <div className="grid gap-4">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={shared} onCheckedChange={(on) => onChange(on ? [{ kind: "shared" }, ...value] : value.filter((s) => s.kind !== "shared"))} />
        나와 공유된 파일
      </label>
      {KINDS.map((k) => (
        <PickList key={k.kind} {...k} value={value} onChange={onChange} />
      ))}
      {value.length === 0 ? <p className="text-sm text-destructive">하나 이상 고르세요.</p> : null}
    </div>
  );
}
