import { useId } from "react";
import { SimpleSelect } from "@/components/simple-select";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { RadioCards } from "@/components/ui/radio-cards";
import { Textarea } from "@/components/ui/textarea";

type Model = "clef-flash" | "clef" | "clef-2";

export interface TriageValue<Mode extends string> {
  mode: Mode;
  model: Model;
  instructions: string;
  threshold: number;
}

const MODEL_LABEL: Record<Model, string> = { "clef-flash": "Clef Flash (빠르고 저렴)", clef: "Clef", "clef-2": "Clef 2 (가장 정확)" };
const MODEL_OPTIONS = (Object.keys(MODEL_LABEL) as Model[]).map((value) => ({ value, label: MODEL_LABEL[value] }));

export interface TriageCopy<Mode extends string> {
  question: string;
  modes: ReadonlyArray<{ value: Mode; title: string; description: string }>;
  placeholder: string;
  fallbackNote: string;
}

export function TriageFields<Mode extends string>({ value, onChange, copy }: { value: TriageValue<Mode>; onChange: (next: TriageValue<Mode>) => void; copy: TriageCopy<Mode> }) {
  const id = useId();
  const set = (patch: Partial<TriageValue<Mode>>) => onChange({ ...value, ...patch });
  return (
    <FieldGroup className="gap-4">
      <Field>
        <FieldTitle>{copy.question}</FieldTitle>
        <RadioCards label={copy.question} value={value.mode} onChange={(mode) => set({ mode })} options={copy.modes} />
      </Field>
      {value.mode === "model" ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldTitle>모델</FieldTitle>
              <SimpleSelect value={value.model} onChange={(model) => model && set({ model })} options={MODEL_OPTIONS} placeholder="모델 고르기" ariaLabel="모델" size="default" className="w-full" />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-threshold`}>기준 확률 ({value.threshold.toFixed(2)})</FieldLabel>
              <input id={`${id}-threshold`} type="range" min={0} max={1} step={0.05} value={value.threshold} onChange={(e) => set({ threshold: Number(e.target.value) })} />
              <FieldDescription>남길 확률이 이 값 이상이면 노트로 만들어요. 높일수록 까다롭게 골라요.</FieldDescription>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor={`${id}-instructions`}>내 기준 (선택)</FieldLabel>
            <Textarea id={`${id}-instructions`} value={value.instructions} onChange={(e) => set({ instructions: e.target.value })} maxLength={2000} placeholder={copy.placeholder} />
            <FieldDescription>{copy.fallbackNote}</FieldDescription>
          </Field>
        </>
      ) : null}
    </FieldGroup>
  );
}
