import { createFileRoute, Outlet } from "@tanstack/react-router";
import { PageHeader } from "@/components/page-header";
import { SettingsNav } from "@/components/settings/settings-nav";

export const Route = createFileRoute("/_app/settings")({
  head: () => ({ meta: [{ title: "설정 · 세컨드 브레인" }] }),
  component: SettingsLayout,
});

function SettingsLayout() {
  return (
    <>
      <PageHeader title="설정" />
      <div className="mx-auto flex w-full max-w-5xl flex-col md:flex-row md:gap-8 md:p-6">
        <SettingsNav />
        <div className="w-full max-w-3xl min-w-0 flex-1 p-4 md:p-0">
          <Outlet />
        </div>
      </div>
    </>
  );
}
