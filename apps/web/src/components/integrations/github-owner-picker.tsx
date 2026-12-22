import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { useId } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { listGithubOwnersFn } from "@/server/fns/integrations";
import { MAX_GITHUB_REPOS, parseGithubRef, parseRepoOf, reposFromSelection, sameGithubName, selectionFromRepos, type GithubOwner, type OwnerSelection } from "@/shared/github";
import { RefList } from "./ref-list";

/** One line of the list: an owner GitHub listed, or one the row already names that it did not. */
type Row = Pick<GithubOwner, "login"> & Partial<GithubOwner>;

const LINK = "underline underline-offset-3 hover:text-foreground";

function InstallLink({ url, children }: { url: string; children: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 ${LINK}`}>
      {children}
      <ExternalLinkIcon aria-hidden="true" className="size-3" />
    </a>
  );
}

/** How much of an owner the sign-in can see, when it is not everything. */
function Reach({ installed, installUrl }: { installed: GithubOwner["installed"]; installUrl: string | null }) {
  switch (installed) {
    case "none":
      return (
        <>
          공개 저장소만 보여요. {installUrl ? <InstallLink url={installUrl}>앱 설치하기</InstallLink> : null}
        </>
      );
    case "suspended":
      return <>GitHub 앱이 일시 중지돼 있어 공개 저장소만 보여요.</>;
    case "selected":
      return <>비공개 저장소는 앱을 설치할 때 고른 것만 보여요.</>;
    case "all":
      return null;
  }
}

interface OwnerRowProps {
  row: Row;
  picked: OwnerSelection | undefined;
  unlisted: boolean;
  installUrl: string | null;
  onPick: (on: boolean) => void;
  onNarrow: (repos: string[]) => void;
}

function OwnerRow({ row, picked, unlisted, installUrl, onPick, onNarrow }: OwnerRowProps) {
  const note = useId();
  const hasNote = unlisted || (row.installed !== undefined && row.installed !== "all");
  return (
    <li className="grid gap-1.5">
      <label className="flex min-w-0 items-start gap-2 text-sm">
        <Checkbox className="mt-0.5" checked={picked !== undefined} onCheckedChange={onPick} aria-describedby={hasNote ? note : undefined} />
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 break-all">{row.login}</span>
          {row.kind ? <Badge variant="outline">{row.kind === "user" ? "개인" : "조직"}</Badge> : null}
        </span>
      </label>
      {hasNote ? (
        <p id={note} className="pl-6 text-xs text-muted-foreground">
          {unlisted ? "지금 로그인한 계정의 목록에는 없어서 공개 저장소만 보여요." : <Reach installed={row.installed!} installUrl={installUrl} />}
        </p>
      ) : null}
      {picked ? (
        <div className="pl-6">
          <RefList
            label={`${row.login}에서 저장소 골라 담기 (선택)`}
            placeholder="저장소 이름 또는 주소"
            hint="비워 두면 모든 저장소를 봐요."
            invalidHint={`${row.login}의 저장소 이름이나 주소로 읽을 수 없어요.`}
            parse={(text) => parseRepoOf(row.login, text)}
            value={picked.repos}
            onChange={onNarrow}
          />
        </div>
      ) : null}
    </li>
  );
}

/** The owners a GitHub connection mirrors, as checkboxes, each narrowable to some of its repositories. */
export function GithubOwnerPicker({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  // Under "accounts", so disconnecting the sign-in drops the list with it.
  const query = useQuery({ queryKey: ["accounts", "github-owners"], queryFn: () => listGithubOwnersFn(), retry: 1 });
  const listed = query.data?.signedIn ? query.data.owners : undefined;
  const installUrl = query.data?.signedIn ? query.data.installUrl : null;

  const selection = selectionFromRepos(value);
  const pickOf = (login: string) => selection.find((s) => sameGithubName(s.owner, login));
  const rows: Row[] = [...(listed ?? []), ...selection.filter((s) => !listed?.some((o) => sameGithubName(o.login, s.owner))).map((s) => ({ login: s.owner }))];

  const change = (next: OwnerSelection[]) => onChange(reposFromSelection(next));
  const replace = (login: string, repos: string[]) => change(selection.map((s) => (sameGithubName(s.owner, login) ? { ...s, repos } : s)));

  return (
    <fieldset className="grid min-w-0 gap-3">
      <legend className="mb-2 text-sm font-medium">가져올 조직과 계정</legend>
      {query.isPending ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner /> 조직 목록을 불러오는 중이에요.
        </p>
      ) : null}
      {query.isError ? (
        <Alert variant="destructive">
          <AlertDescription className="grid justify-items-start gap-2">
            조직 목록을 불러오지 못했어요. {query.error.message}
            <Button type="button" size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
              {query.isFetching ? <Spinner /> : null}
              다시 시도
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {query.data && !query.data.signedIn ? (
        <p className="text-sm text-muted-foreground">
          GitHub에 로그인하면 조직을 고를 수 있어요.{" "}
          <Link to="/settings/account" className={LINK}>
            설정 → 계정에서 로그인
          </Link>
        </p>
      ) : null}
      {rows.length > 0 ? (
        <ul className="grid gap-3">
          {rows.map((row) => (
            <OwnerRow
              key={row.login.toLowerCase()}
              row={row}
              picked={pickOf(row.login)}
              unlisted={listed !== undefined && row.kind === undefined}
              installUrl={installUrl}
              onPick={(on) => change(on ? [...selection, { owner: row.login, repos: [] }] : selection.filter((s) => !sameGithubName(s.owner, row.login)))}
              onNarrow={(repos) => replace(row.login, repos)}
            />
          ))}
        </ul>
      ) : null}
      <RefList
        label="목록에 없는 조직이나 저장소 추가 (선택)"
        placeholder="조직, 조직/저장소 또는 GitHub 주소"
        hint="내가 속하지 않은 조직의 공개 저장소도 가져올 수 있어요. 추가하면 위 목록에 나타나요."
        invalidHint="GitHub 조직이나 저장소의 이름 또는 주소로 읽을 수 없어요."
        parse={parseGithubRef}
        value={[]}
        onChange={(added) => change(selectionFromRepos([...value, ...added]))}
      />
      {listed ? (
        <p className="text-xs text-muted-foreground">
          비공개 저장소까지 보려면 그 조직에 GitHub 앱을 설치해 주세요. 비공개 앱은 앱을 만든 계정에만 설치할 수 있어서, 다른 곳에 설치하려면 앱을 공개로 바꿔야 해요.{" "}
          {installUrl ? <InstallLink url={installUrl}>앱 설치하기</InstallLink> : null}
        </p>
      ) : null}
      {value.length === 0 ? <p className="text-sm text-muted-foreground">조직이나 계정을 하나 이상 골라 주세요.</p> : null}
      {value.length > MAX_GITHUB_REPOS ? <p className="text-sm text-destructive">계정과 저장소는 합쳐서 {MAX_GITHUB_REPOS}개까지 고를 수 있어요.</p> : null}
    </fieldset>
  );
}
