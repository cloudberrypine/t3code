import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import ChatMarkdown from "~/components/ChatMarkdown";
import type { MarkdownExtensions } from "~/markdown/wordsHast";
import { cn } from "~/lib/utils";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { splitMarkdownFrontMatter } from "@t3tools/shared/markdownFrontmatter";

/** The folder a Markdown file's relative links and images resolve from. */
export function fileMarkdownBaseDir(cwd: string, relativePath: string): string {
  const lastSeparator = Math.max(relativePath.lastIndexOf("/"), relativePath.lastIndexOf("\\"));
  return lastSeparator >= 0
    ? resolvePathLinkTarget(relativePath.slice(0, lastSeparator + 1), cwd)
    : cwd;
}

export function FileMarkdownPreview(props: {
  readonly cwd: string;
  readonly relativePath: string;
  readonly text: string;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceMutationId: string | null;
  readonly className?: string;
  readonly extensions?: MarkdownExtensions | undefined;
  readonly onTaskListChange?:
    | ((input: { readonly markerOffset: number; readonly checked: boolean }) => void)
    | undefined;
}) {
  const gt = useGT();
  const imageBaseDir = fileMarkdownBaseDir(props.cwd, props.relativePath);
  // Polyzonia: a leading YAML block shows as its own section instead of being hidden.
  const document = splitMarkdownFrontMatter(props.text);
  const className = props.className ?? "mx-auto max-w-4xl px-6 py-5";
  const markdown = (
    <ChatMarkdown
      text={document.body}
      cwd={props.cwd}
      imageBaseDir={imageBaseDir}
      threadRef={props.threadRef}
      workspaceMutationId={props.workspaceMutationId}
      {...(document.frontMatter === null ? { className } : {})}
      {...(props.extensions ? { extensions: props.extensions } : {})}
      onTaskListChange={
        props.onTaskListChange && document.bodyOffset > 0
          ? ({ markerOffset, checked }) =>
              props.onTaskListChange?.({
                markerOffset: document.bodyOffset + markerOffset,
                checked,
              })
          : props.onTaskListChange
      }
    />
  );
  if (document.frontMatter === null) return markdown;

  return (
    <div className={cn("w-full min-w-0", className)}>
      <section
        aria-label={gt`YAML front matter`}
        className="mb-5 rounded-lg border border-border/60 bg-muted/30 p-4"
      >
        <h2 className="text-xs font-medium text-muted-foreground">
          <T>Front matter</T>
        </h2>
        <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/80">
          <code>{document.frontMatter}</code>
        </pre>
      </section>
      {markdown}
    </div>
  );
}
