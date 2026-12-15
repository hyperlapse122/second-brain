import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { WsDot } from "@/components/ws-dot";
import { workspacesQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";

const GLOBAL_LINKS = [
  { to: "/settings/account", label: "계정" },
  { to: "/settings/notifications", label: "알림" },
  { to: "/settings/tools", label: "도구" },
  { to: "/settings/tokens", label: "접근 토큰" },
  { to: "/settings/connections", label: "연결된 앱" },
  { to: "/settings/export", label: "내보내기" },
  { to: "/settings/workspaces", label: "워크스페이스 관리" },
] as const;

const baseClass = "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground";
const itemClass = cn(baseClass, "data-[status=active]:bg-muted data-[status=active]:font-medium data-[status=active]:text-foreground");

/** A group of links under one label. Stacked from `md`, a run in the horizontal strip below it, where `border-l` keeps the groups apart. */
function NavGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="flex shrink-0 items-center gap-1 not-first:border-l not-first:pl-4 md:flex-col md:items-stretch md:gap-1 md:not-first:border-l-0 md:not-first:pl-0">
      <h2 className="px-1.5 text-xs font-medium text-muted-foreground md:px-2.5 md:pb-1">{label}</h2>
      {children}
    </section>
  );
}

/**
 * Two groups: settings every workspace shares, then one entry per active workspace. The open workspace expands to its
 * own pages, and stays listed while open even if archived, so its pages keep a place in the nav.
 */
export function SettingsNav() {
  const { data: workspaces } = useSuspenseQuery(workspacesQuery());
  const { slug: openSlug } = useParams({ strict: false });
  const listed = workspaces.filter((w) => w.status === "active" || w.slug === openSlug);

  return (
    <nav aria-label="설정" className="border-b md:sticky md:top-20 md:w-52 md:shrink-0 md:self-start md:border-b-0">
      <div className="flex gap-4 overflow-x-auto px-4 py-2 md:flex-col md:gap-6 md:overflow-visible md:p-0">
        <NavGroup label="전체">
          <ul className="flex gap-1 md:flex-col">
            {GLOBAL_LINKS.map((link) => (
              <li key={link.to}>
                <Link to={link.to} activeOptions={{ exact: true, includeSearch: false }} className={itemClass}>
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </NavGroup>
        <NavGroup label="워크스페이스">
          <ul className="flex gap-1 md:flex-col">
            {listed.map((w) => {
              const open = w.slug === openSlug;
              return (
                <li key={w.id} className="flex items-center gap-1 md:flex-col md:items-stretch md:gap-0.5">
                  <Link
                    to="/settings/workspace/$slug"
                    params={{ slug: w.slug }}
                    className={cn(baseClass, open && "font-medium text-foreground")}
                  >
                    <WsDot color={w.color} />
                    {w.name}
                  </Link>
                  {open ? (
                    <ul className="flex gap-1 md:ml-4 md:flex-col md:border-l md:pl-1.5">
                      <li>
                        <Link to="/settings/workspace/$slug" params={{ slug: w.slug }} activeOptions={{ exact: true }} className={itemClass}>
                          일반
                        </Link>
                      </li>
                      <li>
                        <Link to="/settings/workspace/$slug/integrations" params={{ slug: w.slug }} className={itemClass}>
                          연동
                        </Link>
                      </li>
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </NavGroup>
      </div>
    </nav>
  );
}
