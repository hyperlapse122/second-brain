import { GlobeIcon, PlugIcon } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatRelative } from "@/lib/format";
import type { getNoteFn } from "@/server/fns/notes";

type Detail = Awaited<ReturnType<typeof getNoteFn>>;

/** What the ingest agent read for this note: web pages and MCP tool results. Hidden when it read nothing. */
export function NoteSources({ detail }: { detail: Detail }) {
  if (detail.sources.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="sources-title">
      <h2 id="sources-title" className="text-xs font-semibold text-muted-foreground">
        가져온 자료 <span className="tabular">{detail.sources.length}</span>
      </h2>
      <ul className="flex flex-col gap-2">
        {detail.sources.map((s) => {
          const Icon = s.via === "web" ? GlobeIcon : PlugIcon;
          const label = s.title || (s.url ? new URL(s.url).hostname : s.ref.split(" ")[0]);
          return (
            <li key={s.ref}>
              <Collapsible>
                <div className="flex items-center gap-2">
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <CollapsibleTrigger className="min-w-0 flex-1 truncate text-left hover:underline">{label}</CollapsibleTrigger>
                  <span className="shrink-0 text-[0.6875rem] text-muted-foreground">{formatRelative(s.fetchedAt)}</span>
                </div>
                <CollapsibleContent className="mt-1.5 flex flex-col gap-1.5 pl-5.5">
                  {s.url ? (
                    <a href={s.url} target="_blank" rel="noopener noreferrer" className="truncate text-xs text-muted-foreground underline underline-offset-4">
                      {s.url}
                    </a>
                  ) : (
                    <code className="truncate text-[0.6875rem] text-muted-foreground">{s.ref}</code>
                  )}
                  <p className="line-clamp-6 text-xs leading-relaxed whitespace-pre-line text-muted-foreground">{s.excerpt}</p>
                </CollapsibleContent>
              </Collapsible>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
