import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { SimpleSelect } from "@/components/simple-select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { containersQuery } from "@/lib/queries";
import { getInboundSettingsFn, saveInboundSettingsFn } from "@/server/fns/integrations";

/** Which senders' mail lands in this workspace. Each sender belongs to one workspace, so the address is shared. */
export function InboundEmailCard({ workspace }: { workspace: { id: string; name: string; status: string } }) {
  const queryClient = useQueryClient();
  const queryKey = ["inbound-settings", workspace.id];
  const query = useQuery({ queryKey, queryFn: () => getInboundSettingsFn({ data: { workspaceId: workspace.id } }) });
  const containers = useQuery(containersQuery({ workspace: workspace.id, status: "active" }));
  const [allow, setAllow] = useState("");
  const [containerId, setContainerId] = useState<string | null>(null);

  useEffect(() => {
    if (!query.data) return;
    setAllow(query.data.settings.allow.join("\n"));
    setContainerId(query.data.settings.containerId);
  }, [query.data]);

  const save = useMutation({
    mutationFn: () => saveInboundSettingsFn({ data: { workspaceId: workspace.id, allow: allow.split(/[\s,;]+/).filter(Boolean), containerId } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>메일로 캡처</CardTitle>
        <CardDescription>
          {query.data?.address ? (
            <>
              아래 보낸 사람이 <code>{query.data.address}</code>로 보낸 메일은 {workspace.name}의 노트가 돼요.
            </>
          ) : (
            "수신 주소가 설정되지 않았어요 (BRAIN_INBOUND_EMAIL)."
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {workspace.status === "archived" ? (
          <Alert>
            <AlertDescription>보관된 워크스페이스라 메일을 받지 않아요. 아래 보낸 사람은 이 워크스페이스에 묶여 있으니, 다른 워크스페이스로 옮기려면 여기서 지우세요. 되살리면 다시 받아요.</AlertDescription>
          </Alert>
        ) : null}
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`inbound-allow-${workspace.id}`}>허용할 보낸 사람</FieldLabel>
            <Textarea
              id={`inbound-allow-${workspace.id}`}
              rows={4}
              value={allow}
              onChange={(e) => setAllow(e.target.value)}
              placeholder={"me@example.com\n@company.com"}
            />
            <FieldDescription>
              한 줄에 하나씩, 주소 전체 또는 @도메인으로 적어요. 한 보낸 사람은 한 워크스페이스에만 둘 수 있고, 주소 전체가 @도메인보다 먼저 맞춰져요. 비워 두면 이 워크스페이스로는 메일을 받지 않아요.
            </FieldDescription>
          </Field>
          <Field>
            <FieldTitle>컨테이너</FieldTitle>
            <SimpleSelect
              value={containerId}
              onChange={setContainerId}
              options={(containers.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
              placeholder="Inbox"
              ariaLabel="컨테이너"
            />
          </Field>
        </FieldGroup>
        {save.error ? (
          <Alert variant="destructive">
            <AlertDescription>{save.error.message}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex items-center gap-3">
          <Button disabled={save.isPending || !query.data} onClick={() => save.mutate()}>
            {save.isPending ? <Spinner /> : null}
            저장
          </Button>
          {save.isSuccess ? <span className="text-xs text-muted-foreground">저장했어요.</span> : null}
        </div>
      </CardContent>
    </Card>
  );
}
