import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { getPushConfigFn, sendTestPushFn, subscribePushFn, unsubscribePushFn } from "@/server/fns/push";

function keyBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64Url.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

const supported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration("/sw.js");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export function PushCard() {
  const queryClient = useQueryClient();
  const config = useQuery({ queryKey: ["push-config"], queryFn: () => getPushConfigFn() });
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [canPush, setCanPush] = useState(false);

  useEffect(() => {
    setCanPush(supported());
    if (supported()) void currentSubscription().then((s) => setEndpoint(s?.endpoint ?? null));
  }, []);

  const enable = useMutation({
    mutationFn: async () => {
      if (!config.data?.publicKey) throw new Error("서버에 VAPID 키가 설정되지 않았습니다.");
      if ((await Notification.requestPermission()) !== "granted") throw new Error("브라우저에서 알림 권한이 거부되었습니다.");
      const registration = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(config.data.publicKey) }));
      const json = subscription.toJSON();
      await subscribePushFn({ data: { endpoint: subscription.endpoint, p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" } });
      setEndpoint(subscription.endpoint);
      void queryClient.invalidateQueries({ queryKey: ["push-config"] });
    },
  });

  const disable = useMutation({
    mutationFn: async () => {
      const subscription = await currentSubscription();
      if (subscription) {
        await unsubscribePushFn({ data: { endpoint: subscription.endpoint } });
        await subscription.unsubscribe();
      }
      setEndpoint(null);
      void queryClient.invalidateQueries({ queryKey: ["push-config"] });
    },
  });

  const test = useMutation({ mutationFn: () => sendTestPushFn() });
  const error = enable.error ?? disable.error ?? test.error;

  return (
    <Card>
      <CardHeader>
        <CardTitle>푸시 알림</CardTitle>
        <CardDescription>마감 시각이 다가오거나 지난 노트와 주간 리뷰를 알려 드립니다. iPhone에서는 홈 화면에 추가한 뒤 켜세요.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {config.data && !config.data.configured ? (
          <Alert><AlertDescription>서버에 VAPID_PRIVATE_KEY 비밀 값이 없어 푸시를 보낼 수 없습니다.</AlertDescription></Alert>
        ) : null}
        {!canPush ? <p className="text-sm text-muted-foreground">이 브라우저는 웹 푸시를 지원하지 않습니다.</p> : null}
        <p className="text-sm text-muted-foreground">
          {endpoint ? "이 기기에서 알림이 켜져 있습니다." : "이 기기에서 알림이 꺼져 있습니다."} 등록된 기기 {config.data?.subscriptions ?? 0}대
        </p>
        <div className="flex flex-wrap gap-2">
          {endpoint ? (
            <Button variant="outline" disabled={disable.isPending} onClick={() => disable.mutate()}>알림 끄기</Button>
          ) : (
            <Button disabled={!canPush || !config.data?.configured || enable.isPending} onClick={() => enable.mutate()}>
              {enable.isPending ? <Spinner /> : null}
              이 기기에서 알림 켜기
            </Button>
          )}
          <Button variant="outline" disabled={!endpoint || test.isPending} onClick={() => test.mutate()}>
            {test.isPending ? <Spinner /> : null}
            테스트 알림 보내기
          </Button>
        </div>
        {test.data ? <p className="text-xs text-muted-foreground">전송 {test.data.sent} · 실패 {test.data.failed} · 제거 {test.data.removed}</p> : null}
        {error ? <Alert variant="destructive"><AlertDescription>{error.message}</AlertDescription></Alert> : null}
      </CardContent>
    </Card>
  );
}
