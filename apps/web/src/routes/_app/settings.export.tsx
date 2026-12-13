import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { DownloadIcon, UploadIcon } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { importBrainFn } from "@/server/fns/export";

export const Route = createFileRoute("/_app/settings/export")({ component: ExportSettings });

function ExportSettings() {
  const fileRef = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const importFn = useServerFn(importBrainFn);
  const mutation = useMutation({
    mutationFn: async (file: File) => importFn({ data: JSON.parse(await file.text()) }),
    onSuccess: (r) =>
      toast.add({
        title: "가져왔어요",
        description: `워크스페이스 ${r.workspaces}, 컨테이너 ${r.containers}, 노트 ${r.notes}, 연결 ${r.links}개. 이미 있던 항목은 그대로 뒀어요.`,
        type: "success",
      }),
    onError: (e) => toast.add({ title: "가져오지 못했어요", description: e instanceof SyntaxError ? "JSON 파일이 아니에요." : e.message, type: "error" }),
    onSettled: () => qc.invalidateQueries(),
  });

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-10 p-4 md:p-6">
      <section className="flex flex-col gap-3">
        <h2 className="font-semibold">내보내기</h2>
        <p className="text-sm text-muted-foreground">
          워크스페이스, PARA 컨테이너, 노트(휴지통 포함), 연결을 JSON 파일 하나로 받아요. 백업이나 이사할 때 쓰세요.
        </p>
        <div>
          <Button render={<a href="/api/export" download />} nativeButton={false} variant="outline">
            <DownloadIcon data-icon="inline-start" />
            JSON 내려받기
          </Button>
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="font-semibold">가져오기</h2>
        <p className="text-sm text-muted-foreground">
          내보낸 파일을 다시 넣어요. 같은 항목이 이미 있으면 건너뛰니, 같은 파일을 두 번 넣어도 안전해요. 가져온 노트는 검색 색인을 다시 만들어요.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) mutation.mutate(file);
            e.target.value = "";
          }}
        />
        <div>
          <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={mutation.isPending}>
            {mutation.isPending ? <Spinner data-icon="inline-start" /> : <UploadIcon data-icon="inline-start" />}
            JSON 파일 고르기
          </Button>
        </div>
      </section>
    </div>
  );
}
