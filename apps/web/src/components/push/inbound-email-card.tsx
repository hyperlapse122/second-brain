import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { TargetSelect, type Target } from "@/components/integrations/target-select";
import { getInboundSettingsFn, saveInboundSettingsFn } from "@/server/fns/integrations";

export function InboundEmailCard() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["inbound-settings"], queryFn: () => getInboundSettingsFn() });
  const [allow, setAllow] = useState("");
  const [target, setTarget] = useState<Target>({ workspaceId: null, containerId: null });

  useEffect(() => {
    if (!query.data) return;
    setAllow(query.data.settings.allow.join("\n"));
    setTarget({ workspaceId: query.data.settings.workspaceId, containerId: query.data.settings.containerId });
  }, [query.data]);

  const save = useMutation({
    mutationFn: () => saveInboundSettingsFn({ data: { allow: allow.split(/[\s,;]+/).filter(Boolean), ...target } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["inbound-settings"] }),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>메일로 캡처</CardTitle>
        <CardDescription>
          {query.data?.address ? <>이 주소로 보낸 메일이 노트가 됩니다: <code>{query.data.address}</code></> : "수신 주소가 설정되지 않았습니다 (BRAIN_INBOUND_EMAIL)."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <label className="grid gap-1.5 text-sm">
          허용할 보낸 사람
          <Textarea rows={4} value={allow} onChange={(e) => setAllow(e.target.value)} placeholder={"me@example.com\n@company.com"} />
          <span className="text-xs text-muted-foreground">한 줄에 하나씩. 주소 전체 또는 @도메인 형식입니다. 비어 있으면 모든 메일을 거부합니다.</span>
        </label>
        <TargetSelect value={target} onChange={setTarget} allowDefault />
        {save.error ? <Alert variant="destructive"><AlertDescription>{save.error.message}</AlertDescription></Alert> : null}
        <div className="flex items-center gap-3">
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? <Spinner /> : null}
            저장
          </Button>
          {save.isSuccess ? <span className="text-xs text-muted-foreground">저장했습니다.</span> : null}
        </div>
      </CardContent>
    </Card>
  );
}
