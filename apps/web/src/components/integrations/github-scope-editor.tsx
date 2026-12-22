import { Checkbox } from "@/components/ui/checkbox";
import type { GithubScope } from "@/shared/github";
import { GithubOwnerPicker } from "./github-owner-picker";

/** What a GitHub connection mirrors: the owners it covers, and everything there or only what involves the account. */
export function GithubScopeEditor({ value, onChange }: { value: GithubScope; onChange: (next: GithubScope) => void }) {
  return (
    <div className="grid gap-4">
      <GithubOwnerPicker value={value.repos} onChange={(repos) => onChange({ ...value, repos })} />
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={value.involvement === "mine"} onCheckedChange={(on) => onChange({ ...value, involvement: on ? "mine" : "all" })} />
        나와 관련된 것만 (작성, 담당, 멘션, 리뷰 요청, 댓글)
      </label>
    </div>
  );
}
