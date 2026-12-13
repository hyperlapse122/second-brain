import { Markdown, type MarkdownComponents } from "@tanstack/markdown/react";
import { Link } from "@tanstack/react-router";
import { ImageIcon } from "lucide-react";
import { createContext, useContext } from "react";
import { cn } from "@/lib/utils";

/** True inside a rendered link, so an image there does not nest a second `<a>`. */
const InsideLink = createContext(false);

const components = {
  a({ href, children, ...props }) {
    const internal = href?.startsWith("/") && !href.startsWith("//") && !href.startsWith("/\\");
    return (
      <InsideLink value>
        {internal ? (
          <Link to={href} className={props.className}>
            {children}
          </Link>
        ) : (
          <a {...props} href={href} rel="noopener noreferrer nofollow" target="_blank">
            {children}
          </a>
        )}
      </InsideLink>
    );
  },
  img({ src, alt, title }) {
    return <ImageLink src={typeof src === "string" ? src : undefined} label={alt || title || "이미지"} />;
  },
} satisfies MarkdownComponents;

function ImageLink({ src, label }: { src?: string; label: string }) {
  const insideLink = useContext(InsideLink);
  const content = (
    <>
      <ImageIcon className="mr-1 inline size-3.5 align-[-0.125em]" aria-hidden />
      {label}
    </>
  );
  if (!src || insideLink) return <span className="text-muted-foreground">{content}</span>;
  return (
    <a href={src} rel="noopener noreferrer nofollow" target="_blank" title={`이미지 열기: ${src}`}>
      {content}
    </a>
  );
}

export function NoteMarkdown({ source, className }: { source: string; className?: string }) {
  return (
    <div className={cn("prose-note", className)}>
      <Markdown components={components}>{linkCitations(source).markdown}</Markdown>
    </div>
  );
}

const NOTE_REF = /\[(n_[0-9a-z]{22})\]/g;

export function linkCitations(text: string): { markdown: string; cited: string[] } {
  const cited: string[] = [];
  const markdown = text.replace(NOTE_REF, (_m, id: string) => {
    let n = cited.indexOf(id);
    if (n === -1) n = cited.push(id) - 1;
    return `[[${n + 1}]](/notes/${id})`;
  });
  return { markdown, cited };
}
