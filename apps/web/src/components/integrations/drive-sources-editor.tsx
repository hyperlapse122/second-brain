import { Checkbox } from "@/components/ui/checkbox";
import { parseDriveRef, type DriveSource } from "@/shared/drive";
import { RefList } from "./ref-list";

const KINDS = [
  { kind: "folder", label: "폴더", placeholder: "폴더 주소 또는 ID", hint: "그 폴더 아래의 모든 파일을 가져와요." },
  { kind: "drive", label: "공유 드라이브", placeholder: "공유 드라이브 주소 또는 ID", hint: "그 드라이브의 모든 파일을 가져와요." },
] as const;

/** Which Drive files a Google connection mirrors: those shared with the owner, and any folders or shared drives picked by address. */
export function DriveSourcesEditor({ value, onChange }: { value: DriveSource[]; onChange: (next: DriveSource[]) => void }) {
  const shared = value.some((s) => s.kind === "shared");
  return (
    <div className="grid gap-4">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={shared} onCheckedChange={(on) => onChange(on ? [{ kind: "shared" }, ...value] : value.filter((s) => s.kind !== "shared"))} />
        나와 공유된 파일
      </label>
      {KINDS.map(({ kind, ...copy }) => (
        <RefList
          key={kind}
          {...copy}
          invalidHint="Drive 주소나 ID로 읽을 수 없어요."
          parse={parseDriveRef}
          value={value.flatMap((s) => (s.kind === kind ? [s.id] : []))}
          onChange={(ids) => onChange([...value.filter((s) => s.kind !== kind), ...ids.map((id) => ({ kind, id }))])}
        />
      ))}
      {value.length === 0 ? <p className="text-sm text-destructive">하나 이상 고르세요.</p> : null}
    </div>
  );
}
