import { Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const signedOut = error instanceof Error && /sign in/i.test(error.message);
  return (
    <div className="mx-auto flex max-w-md flex-col items-start gap-3 px-6 py-24">
      <h1 className="text-lg font-semibold">{signedOut ? "다시 로그인해 주세요" : "문제가 생겼어요"}</h1>
      <p className="text-sm text-muted-foreground">
        {signedOut ? "세션이 만료됐어요. 로그인하면 보던 화면으로 돌아옵니다." : error instanceof Error ? error.message : String(error)}
      </p>
      <div className="flex gap-2">
        {signedOut ? (
          <Button render={<Link to="/login" search={{ next: router.state.location.href }} />} nativeButton={false}>
            로그인
          </Button>
        ) : (
          <Button
            variant="outline"
            onClick={() => {
              reset();
              void router.invalidate();
            }}
          >
            다시 시도
          </Button>
        )}
      </div>
    </div>
  );
}
