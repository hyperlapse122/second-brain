import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  ArchiveIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  FolderKanbanIcon,
  HouseIcon,
  InboxIcon,
  LayersIcon,
  LogOutIcon,
  MessageCircleQuestionIcon,
  MoonStarIcon,
  NotebookTextIcon,
  RotateCcwIcon,
  SearchIcon,
  SettingsIcon,
} from "lucide-react";
import { BrainMark } from "@/components/brain-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { WsDot } from "@/components/ws-dot";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { dreamsQuery } from "@/lib/queries";
import { useWorkspaceScope } from "@/lib/workspace";
import { logout } from "@/server/fns/session";
import { openCommandPalette } from "./command-palette";

type NavItem = { label: string; to: string; search?: Record<string, string>; icon: typeof HouseIcon; match: (path: string, search: Record<string, unknown>) => boolean };

const MAIN: NavItem[] = [
  { label: "홈", to: "/", icon: HouseIcon, match: (p) => p === "/" },
  { label: "인박스", to: "/inbox", icon: InboxIcon, match: (p) => p === "/inbox" },
  { label: "노트", to: "/notes", icon: NotebookTextIcon, match: (p) => p.startsWith("/notes") },
  { label: "정리 제안", to: "/dreams", icon: MoonStarIcon, match: (p) => p === "/dreams" },
];

const PARA: NavItem[] = [
  { label: "프로젝트", to: "/para", search: { tab: "project" }, icon: FolderKanbanIcon, match: (p, s) => p === "/para" && (s.tab ?? "project") === "project" },
  { label: "영역", to: "/para", search: { tab: "area" }, icon: LayersIcon, match: (p, s) => p === "/para" && s.tab === "area" },
  { label: "자료", to: "/para", search: { tab: "resource" }, icon: BookOpenIcon, match: (p, s) => p === "/para" && s.tab === "resource" },
  { label: "보관함", to: "/para", search: { tab: "archive" }, icon: ArchiveIcon, match: (p, s) => p === "/para" && s.tab === "archive" },
];

const EXPRESS: NavItem[] = [
  { label: "묻기", to: "/ask", icon: MessageCircleQuestionIcon, match: (p) => p === "/ask" },
  { label: "주간 리뷰", to: "/reviews", icon: RotateCcwIcon, match: (p) => p === "/reviews" },
];

export function AppSidebar() {
  const { workspaces, current } = useWorkspaceScope();
  const location = useRouterState({ select: (s) => ({ pathname: s.location.pathname, search: s.location.search as Record<string, unknown> }) });
  const inboxCount = (current ? [current] : workspaces).reduce((sum, w) => sum + w.inboxCount, 0);
  const { data: pendingDreams } = useQuery(dreamsQuery(current?.slug, "pending"));
  const counts: Record<string, number> = { "/inbox": inboxCount, "/dreams": pendingDreams?.length ?? 0 };
  const { setOpenMobile } = useSidebar();

  const renderItems = (items: NavItem[]) =>
    items.map((item) => {
      const active = item.match(location.pathname, location.search);
      return (
        <SidebarMenuItem key={item.label}>
          <SidebarMenuButton
            isActive={active}
            tooltip={item.label}
            render={<Link to={item.to} search={(prev: Record<string, unknown>) => ({ ws: prev.ws as string | undefined, ...item.search })} onClick={() => setOpenMobile(false)} />}
          >
            <item.icon />
            <span>{item.label}</span>
          </SidebarMenuButton>
          {(counts[item.to] ?? 0) > 0 ? <SidebarMenuBadge className="tabular">{counts[item.to]}</SidebarMenuBadge> : null}
        </SidebarMenuItem>
      );
    });

  return (
    <Sidebar variant="sidebar" collapsible="offcanvas" className="border-r-0">
      <SidebarHeader className="gap-3 px-3 pt-4">
        <div className="flex items-center gap-2 px-1.5">
          <BrainMark className="size-5 text-ws" />
          <span className="text-sm font-semibold">세컨드 브레인</span>
        </div>
        <WorkspaceSwitcher />
        <button
          type="button"
          onClick={() => openCommandPalette()}
          className="flex h-8 items-center gap-2 rounded-md border bg-background/70 px-2.5 text-sm text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
        >
          <SearchIcon className="size-3.5" />
          <span className="flex-1 text-left">기록 · 검색</span>
          <Kbd>⌘K</Kbd>
        </button>
      </SidebarHeader>
      <SidebarContent className="px-1">
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>{renderItems(MAIN)}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>PARA</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>{renderItems(PARA)}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>꺼내 쓰기</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>{renderItems(EXPRESS)}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="px-3 pb-3">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={location.pathname.startsWith("/settings")}
              render={<Link to="/settings" onClick={() => setOpenMobile(false)} />}
            >
              <SettingsIcon />
              <span>설정</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <div className="flex items-center justify-between gap-2 px-1">
          <ThemeToggle />
          <LogoutButton />
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}

function WorkspaceSwitcher() {
  const { workspaces, current } = useWorkspaceScope();
  const navigate = useNavigate();
  const active = workspaces.filter((w) => w.status === "active");
  const archived = workspaces.filter((w) => w.status === "archived");
  const select = (slug: string | undefined) =>
    navigate({ to: ".", search: (prev: Record<string, unknown>) => ({ ...prev, ws: slug }) });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="flex h-10 w-full items-center gap-2.5 rounded-lg border bg-background/80 px-2.5 text-left shadow-xs transition-colors hover:bg-background"
          />
        }
      >
        <WsDot color={current?.color} />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="truncate text-sm font-medium">{current?.name ?? "전체 워크스페이스"}</span>
          <span className="truncate text-xs text-muted-foreground">
            {current ? `노트 ${current.noteCount}개` : `${active.length}개 워크스페이스`}
          </span>
        </span>
        <ChevronsUpDownIcon className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-(--anchor-width) min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>워크스페이스</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => select(undefined)}>
            <WsDot />
            <span className="flex-1">전체</span>
            {!current ? <CheckIcon /> : null}
          </DropdownMenuItem>
          {active.map((w) => (
            <DropdownMenuItem key={w.id} onClick={() => select(w.slug)}>
              <WsDot color={w.color} />
              <span className="flex-1 truncate">{w.name}</span>
              {w.inboxCount > 0 ? <span className="text-xs text-muted-foreground tabular">{w.inboxCount}</span> : null}
              {current?.id === w.id ? <CheckIcon /> : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {archived.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>보관된 워크스페이스</DropdownMenuLabel>
              {archived.map((w) => (
                <DropdownMenuItem key={w.id} onClick={() => select(w.slug)} className="text-muted-foreground">
                  <WsDot color={w.color} className="opacity-50" />
                  <span className="flex-1 truncate">{w.name}</span>
                  {current?.id === w.id ? <CheckIcon /> : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem render={<Link to="/settings" />}>
            <SettingsIcon />
            워크스페이스 관리
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LogoutButton() {
  const logoutFn = useServerFn(logout);
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
      onClick={async () => {
        await logoutFn();
        await navigate({ to: "/login", search: {} });
      }}
    >
      <LogOutIcon className="size-3.5" />
      로그아웃
    </button>
  );
}
