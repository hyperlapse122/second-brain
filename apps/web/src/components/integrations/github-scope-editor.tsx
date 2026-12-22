import { Checkbox } from "@/components/ui/checkbox";
import { parseGithubRef, type GithubScope } from "@/shared/github";
import { RefList } from "./ref-list";

/** What a GitHub connection mirrors: what involves the owner or everything, in all repositories or only the ones named. */
export function GithubScopeEditor({ value, onChange }: { value: GithubScope; onChange: (next: GithubScope) => void }) {
  return (
    <div className="grid gap-4">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={value.involvement === "mine"} onCheckedChange={(on) => onChange({ ...value, involvement: on ? "mine" : "all" })} />
        나와 관련된 것만 (작성, 담당, 멘션, 리뷰 요청, 댓글)
      </label>
      <RefList
        label="저장소"
        placeholder="owner/name, owner 또는 GitHub 주소"
        hint="계정이나 조직 이름만 적으면 그 아래 저장소를 모두 봐요. 비워 두면 저장소를 가리지 않아요."
        invalidHint="GitHub 주소나 이름으로 읽을 수 없어요."
        parse={parseGithubRef}
        value={value.repos}
        onChange={(repos) => onChange({ ...value, repos })}
      />
      {value.involvement === "all" && value.repos.length === 0 ? <p className="text-sm text-destructive">모두 가져오려면 저장소를 하나 이상 고르세요.</p> : null}
    </div>
  );
}
