import { T, useGT } from "gt-react";
import { ListTreeIcon } from "lucide-react";
import { useState } from "react";
import { behaviourOutline } from "@t3tools/shared/behaviour";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSearchInput,
  MenuTrigger,
} from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

/**
 * A .beh file's outline in the file's toolbar: its units, their params and memory and fields,
 * states, fns and enums, and its bindings, filtered by name; a choice reveals its line. The
 * layout is a first draft for the user's look.
 */
export function SourceOutlineMenu({
  path,
  contents,
  onReveal,
}: {
  path: string;
  contents: string;
  onReveal: (line: number) => void;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const entries = behaviourOutline(path, contents);
  if (entries.length === 0) return null;
  const query = filter.trim().toLowerCase();
  // A filter flattens the outline: the names it matches, each with its kind.
  const visible = query
    ? entries.filter((entry) => entry.name.toLowerCase().includes(query))
    : entries;
  return (
    <Menu onOpenChange={(open) => (open ? undefined : setFilter(""))}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  type="button"
                  className="shrink-0"
                  aria-label={gt("Outline")}
                  variant="ghost"
                  size="icon-sm"
                />
              }
            />
          }
        >
          <ListTreeIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="bottom">
          <T>Outline</T>
        </TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" className="max-h-120 max-w-100" data-source-outline>
        <MenuSearchInput
          autoFocus
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
          placeholder={gt("Filter symbols")}
          aria-label={gt("Filter symbols")}
        />
        {visible.length === 0 ? (
          <MenuItem disabled>
            <T>No symbols match</T>
          </MenuItem>
        ) : null}
        {visible.map((entry) => (
          <MenuItem
            key={`${entry.line}:${entry.kind}:${entry.name}`}
            onClick={() => onReveal(entry.line)}
          >
            <span
              className="flex min-w-0 flex-1 items-baseline gap-2"
              style={query ? undefined : { paddingInlineStart: `${entry.depth}rem` }}
            >
              <MenuItemLabel>{entry.name}</MenuItemLabel>
              {/* The behaviour language's own words (state, fn, param), code that stays English. */}
              <MenuItemDetail>{entry.kind}</MenuItemDetail>
            </span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
