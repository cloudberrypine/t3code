import type { PolyzoniaMeshValidateResult } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { Redo2Icon, Undo2Icon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Toggle } from "~/components/ui/toggle";

export type MeshEditTool = "vertex" | "triangle" | "joint";

/** The validator's answer, or why it could not be asked. */
export type MeshValidation = PolyzoniaMeshValidateResult | { status: "error"; reason: string };

const TOOLS = [
  { tool: "vertex", label: msg("Move vertices") },
  { tool: "triangle", label: msg("Colour triangles") },
  { tool: "joint", label: msg("Move joints") },
] as const;

export function MeshEditToolbar(props: {
  tool: MeshEditTool;
  onToolChange: (tool: MeshEditTool) => void;
  hasJoints: boolean;
  color: string;
  onColorChange: (color: string) => void;
  selectedCount: number;
  onApplyColor: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  dirty: boolean;
  canSave: boolean;
  saving: boolean;
  onSave: () => void;
  status: string | null;
  statusIsError: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-border/60 bg-muted/20 px-3 py-1.5">
      {TOOLS.map(({ tool, label }) => (
        <Toggle
          key={tool}
          size="sm"
          pressed={props.tool === tool}
          onPressedChange={(pressed) => {
            if (pressed) props.onToolChange(tool);
          }}
          disabled={tool === "joint" && !props.hasJoints}
        >
          {m(label)}
        </Toggle>
      ))}
      {props.tool === "triangle" && (
        <>
          <input
            type="color"
            aria-label={gt("Triangle colour")}
            className="ml-1 h-6 w-8 cursor-pointer rounded border border-border bg-transparent p-0"
            value={props.color}
            onChange={(event) => props.onColorChange(event.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            onClick={props.onApplyColor}
            disabled={props.selectedCount === 0}
          >
            {props.selectedCount > 1
              ? gt("Apply to {count}", { count: props.selectedCount })
              : gt("Apply colour")}
          </Button>
        </>
      )}
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt("Undo")}
        onClick={props.onUndo}
        disabled={!props.canUndo}
      >
        <Undo2Icon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt("Redo")}
        onClick={props.onRedo}
        disabled={!props.canRedo}
      >
        <Redo2Icon />
      </Button>
      <Button
        size="sm"
        onClick={props.onSave}
        disabled={!props.canSave || !props.dirty || props.saving}
      >
        {props.saving ? gt("Saving…") : gt("Save", { $context: "verb, writes the mesh file" })}
      </Button>
      {props.status && (
        <span
          role="status"
          className={`ml-auto text-2xs ${props.statusIsError ? "text-destructive" : "text-muted-foreground"}`}
        >
          {props.status}
        </span>
      )}
    </div>
  );
}

export function MeshConflictBanner(props: { onReload: () => void; onKeep: () => void }) {
  const gt = useGT();
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 border-b border-warning/40 bg-warning/10 px-3 py-1.5 text-xs"
    >
      <span className="min-w-0 flex-1">
        {gt(
          "The file changed on disk. Reloading drops your unsaved edits. Keeping them means the next save replaces the change on disk.",
        )}
      </span>
      <Button size="sm" variant="outline" onClick={props.onReload}>
        {gt("Reload from disk")}
      </Button>
      <Button size="sm" variant="ghost" onClick={props.onKeep}>
        {gt("Keep my edits")}
      </Button>
    </div>
  );
}

const SEVERITY_CLASS = {
  error: "text-destructive",
  warning: "text-warning",
  note: "text-muted-foreground",
} as const;

export function MeshValidationPanel(props: {
  validation: MeshValidation | null;
  running: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(true);
  const { validation } = props;
  if (props.running && !validation)
    return (
      <div className="shrink-0 border-t border-border/60 px-3 py-1.5 text-2xs text-muted-foreground">
        {gt("Checking the mesh…")}
      </div>
    );
  if (!validation) return null;
  // No validator, or none reachable, is a note: only a check that ran and broke is a warning.
  if (validation.status !== "checked")
    return (
      <div
        className={`shrink-0 whitespace-pre-wrap border-t border-border/60 px-3 py-1.5 text-2xs ${validation.status === "failed" ? "text-warning" : "text-muted-foreground"}`}
      >
        {validation.status === "failed"
          ? gt("The mesh check did not finish ({command}): {reason}", {
              command: validation.command,
              reason: validation.reason,
            })
          : gt("Not checked: {reason}", { reason: validation.reason })}
      </div>
    );
  const count = (severity: "error" | "warning" | "note") =>
    validation.findings.filter((finding) => finding.severity === severity).length;
  const errors = count("error");
  const warnings = count("warning");
  const notes = count("note");
  return (
    <div className="flex max-h-40 shrink-0 flex-col border-t border-border/60 text-2xs">
      <button
        type="button"
        className="flex items-center gap-2 px-3 py-1.5 text-left text-muted-foreground hover:text-foreground"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={errors ? SEVERITY_CLASS.error : warnings ? SEVERITY_CLASS.warning : ""}>
          {props.running
            ? gt(
                "Checking again. Last check: {errors, plural, one {{errors} error} other {{errors} errors}}, {warnings, plural, one {{warnings} warning} other {{warnings} warnings}}, {notes, plural, one {{notes} note} other {{notes} notes}}",
                { errors, warnings, notes },
              )
            : gt(
                "Mesh check: {errors, plural, one {{errors} error} other {{errors} errors}}, {warnings, plural, one {{warnings} warning} other {{warnings} warnings}}, {notes, plural, one {{notes} note} other {{notes} notes}}",
                { errors, warnings, notes },
              )}
        </span>
      </button>
      {open && (
        <ul className="min-h-0 overflow-y-auto px-3 pb-1.5">
          <li className="py-0.5 font-mono text-muted-foreground">{validation.command}</li>
          {validation.findings.map((finding) => (
            <li
              key={`${finding.severity}\u0000${finding.code}\u0000${finding.message}`}
              className="py-0.5"
            >
              <span className={`font-medium ${SEVERITY_CLASS[finding.severity]}`}>
                {finding.severity} {finding.code}
              </span>{" "}
              <span className="text-foreground/80">{finding.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
