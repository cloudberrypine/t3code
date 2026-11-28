import type { Definition } from "@t3tools/client-runtime/definition-navigation";
import { Menu, MenuItem, MenuPopup } from "~/components/ui/menu";
import type { DefinitionChoice } from "~/hooks/useDefinitionNavigation";
import type { NavigationAnchor } from "~/lib/angelScriptNavigation";

export interface SourcePickerState {
  open: boolean;
  /** The clicked name, where it stands now. */
  anchor: NavigationAnchor;
  definitions: DefinitionChoice[];
  choose: (definition: Definition) => void;
}

/**
 * Several results of a Cmd or Ctrl click, under the clicked name: a declaration's uses (find
 * references) or equal-ranked overloads, each with its line's text when it has one and its
 * place. The layout is a first draft for the user's look.
 */
export function SourceDefinitionPicker({
  picker,
  onClose,
}: {
  picker: SourcePickerState | null;
  onClose: () => void;
}) {
  if (!picker) return null;
  return (
    <Menu
      open={picker.open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <MenuPopup
        anchor={picker.anchor}
        side="bottom"
        align="start"
        className="max-w-120"
        data-source-definition-picker
      >
        {picker.definitions.map((definition) => (
          <MenuItem
            key={`${definition.path}:${definition.line}`}
            onClick={() => picker.choose(definition)}
          >
            <div className="flex min-w-0 flex-1 flex-col">
              {definition.text ? (
                <span className="truncate font-mono text-xs">{definition.text}</span>
              ) : null}
              <span className="truncate text-muted-foreground text-xs">
                {definition.path}:{definition.line}
              </span>
            </div>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
