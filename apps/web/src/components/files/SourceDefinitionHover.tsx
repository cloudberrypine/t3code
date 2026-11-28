import type { DefinitionPreview } from "@t3tools/client-runtime/definition-navigation";
import { Tooltip, TooltipPopup } from "~/components/ui/tooltip";

export interface SourceHoverState {
  open: boolean;
  /** The hovered name's text rectangle, in the viewport, when the pointer came to rest. */
  rect: DOMRect;
  previews: DefinitionPreview[];
}

/**
 * Hover: the definition of the name the pointer rests on, in the code tooltip's style (the
 * comment above it, its declaration and where it is). The layout is a first draft for the
 * user's look.
 */
export function SourceDefinitionHover({ hover }: { hover: SourceHoverState | null }) {
  if (!hover) return null;
  const { rect } = hover;
  return (
    <Tooltip open={hover.open}>
      <TooltipPopup
        anchor={{ getBoundingClientRect: () => rect }}
        side="top"
        align="start"
        variant="code"
        data-source-definition-hover
      >
        <div className="flex flex-col gap-2">
          {hover.previews.map((preview) => (
            <div key={`${preview.path}:${preview.line}`} className="flex flex-col gap-0.5">
              {preview.comment.length > 0 ? (
                <div className="whitespace-pre-wrap text-muted-foreground">
                  {preview.comment.join("\n")}
                </div>
              ) : null}
              <div className="whitespace-pre-wrap">{preview.code.join("\n")}</div>
              <div className="text-muted-foreground">
                {preview.path}:{preview.line}
              </div>
            </div>
          ))}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
