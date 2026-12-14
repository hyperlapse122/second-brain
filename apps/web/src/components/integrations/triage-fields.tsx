import { Textarea } from "@/components/ui/textarea";
import { nativeSelectClass } from "./target-select";

type Model = "clef-flash" | "clef" | "clef-2";

export interface TriageValue<Mode extends string> {
  mode: Mode;
  model: Model;
  instructions: string;
  threshold: number;
}

const MODEL_LABEL: Record<Model, string> = { "clef-flash": "Clef Flash (빠르고 저렴)", clef: "Clef", "clef-2": "Clef 2 (가장 정확)" };

export interface TriageCopy<Mode extends string> {
  /** The question above the mode select. */
  question: string;
  modes: ReadonlyArray<{ value: Mode; label: string }>;
  placeholder: string;
  /** What happens when the model cannot answer. */
  fallbackNote: string;
}

/** The mode, model, threshold, and instructions that every triage policy shares. The mode named `model` reveals the rest. */
export function TriageFields<Mode extends string>({ value, onChange, copy }: { value: TriageValue<Mode>; onChange: (next: TriageValue<Mode>) => void; copy: TriageCopy<Mode> }) {
  const set = (patch: Partial<TriageValue<Mode>>) => onChange({ ...value, ...patch });
  return (
    <>
      <label className="grid gap-1.5 text-sm">
        {copy.question}
        <select className={nativeSelectClass} value={value.mode} onChange={(e) => set({ mode: e.target.value as Mode })}>
          {copy.modes.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
      </label>
      {value.mode === "model" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm">
              모델
              <select className={nativeSelectClass} value={value.model} onChange={(e) => set({ model: e.target.value as Model })}>
                {(Object.keys(MODEL_LABEL) as Model[]).map((m) => (
                  <option key={m} value={m}>{MODEL_LABEL[m]}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm">
              기준 확률 ({value.threshold.toFixed(2)})
              <input type="range" min={0} max={1} step={0.05} value={value.threshold} onChange={(e) => set({ threshold: Number(e.target.value) })} />
              <span className="text-xs text-muted-foreground">남길 확률이 이 값 이상이면 노트로 만듭니다. 높일수록 까다롭게 고릅니다.</span>
            </label>
          </div>
          <label className="grid gap-1.5 text-sm">
            내 기준 (선택)
            <Textarea value={value.instructions} onChange={(e) => set({ instructions: e.target.value })} maxLength={2000} placeholder={copy.placeholder} />
          </label>
          <p className="text-xs text-muted-foreground">{copy.fallbackNote}</p>
        </>
      ) : null}
    </>
  );
}
