import { z } from "zod";
import { Alert, AlertDescription } from "@/components/ui/alert";

/** The search params the Microsoft 365 callback leaves on the page it returns to. */
export const integrationOauthSearch = z.object({
  oauth: z.enum(["connected", "denied", "stale", "failed"]).optional(),
  integration: z.string().optional(),
});

const FAILURES = {
  denied: "로그인을 취소했거나 권한이 허용되지 않았어요. 다시 로그인해 보세요.",
  stale: "이미 쓴 로그인 링크예요. 연동 화면에서 로그인을 다시 시작하세요.",
  failed: "Microsoft 로그인을 끝내지 못했어요. 자세한 원인은 연결 항목에 표시돼요.",
} as const;

export function IntegrationOauthAlert({ oauth, integration }: z.infer<typeof integrationOauthSearch>) {
  if (!oauth) return null;
  if (oauth === "connected") {
    return (
      <Alert>
        <AlertDescription>{integration ?? "Microsoft 365"}에 로그인했어요. 이제 지금 동기화하거나 15분 주기를 기다리면 됩니다.</AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert variant="destructive">
      <AlertDescription>{FAILURES[oauth]}</AlertDescription>
    </Alert>
  );
}
