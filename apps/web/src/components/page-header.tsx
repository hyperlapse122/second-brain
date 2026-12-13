import type { ReactNode } from "react";
import { SidebarTrigger } from "@/components/ui/sidebar";

export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="sticky top-0 z-10 flex min-h-14 items-center gap-3 border-b border-border/70 bg-background/85 px-4 backdrop-blur-md supports-[backdrop-filter]:bg-background/70 md:px-6">
      <SidebarTrigger className="-ml-1.5 md:hidden" />
      <div className="flex min-w-0 flex-1 items-baseline gap-3">
        <h1 className="truncate text-[0.9375rem] font-semibold">{title}</h1>
        {description ? <p className="hidden truncate text-sm text-muted-foreground sm:block">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}
