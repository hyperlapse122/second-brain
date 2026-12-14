import { createFileRoute, Link, Outlet, useRouterState } from "@tanstack/react-router";
import { PageHeader } from "@/components/page-header";
import { cn } from "@/lib/utils";

const TABS = [
  { to: "/settings", label: "워크스페이스" },
  { to: "/settings/tokens", label: "접근 토큰" },
  { to: "/settings/connections", label: "연결된 앱" },
  { to: "/settings/integrations", label: "연동" },
  { to: "/settings/tools", label: "도구" },
  { to: "/settings/notifications", label: "알림" },
  { to: "/settings/export", label: "내보내기" },
  { to: "/settings/account", label: "계정" },
] as const;

export const Route = createFileRoute("/_app/settings")({
  head: () => ({ meta: [{ title: "설정 · 세컨드 브레인" }] }),
  component: SettingsLayout,
});

function SettingsLayout() {
  const pathname = useRouterState({ select: (s) => s.location.pathname.replace(/\/$/, "") });
  return (
    <>
      <PageHeader title="설정" />
      <nav aria-label="설정" className="border-b px-4 md:px-6">
        <ul className="mx-auto flex w-full max-w-3xl gap-1 overflow-x-auto">
          {TABS.map((tab) => {
            const active = pathname === tab.to;
            return (
              <li key={tab.to}>
                <Link
                  to={tab.to}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative inline-flex h-10 items-center px-3 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground",
                    active && "font-medium text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-foreground",
                  )}
                >
                  {tab.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <Outlet />
    </>
  );
}
