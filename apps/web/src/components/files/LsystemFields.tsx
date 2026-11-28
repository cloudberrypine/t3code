/**
 * Polyzonia: the L-system view's fields, every one a file holds, read from the file itself. Each
 * change writes only that value's token (withLsystemValue), so a save keeps the file's form.
 * Inline meshes, and adding or removing entries, are the JSON tab's.
 */
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import type { LsystemField } from "@t3tools/client-runtime/polyzonia-lsystem";
import type { MeshSourcePath } from "@t3tools/client-runtime/polyzonia-mesh-source";

import { Checkbox } from "~/components/ui/checkbox";

type Primitive = number | boolean | string;
export interface FieldEdit {
  readonly path: MeshSourcePath;
  readonly value: Primitive;
}

/**
 * What every field needs: how to change the document, and the field the engine refused. It holds
 * no document, so a field no edit touched draws nothing again.
 */
export interface FieldsContext {
  readonly set: (edits: readonly FieldEdit[]) => void;
  readonly error: { readonly path: MeshSourcePath; readonly message: string } | null;
}

type ObjectField = Extract<LsystemField, { kind: "object" }>;
type ValueField = Extract<LsystemField, { kind: "value" }>;
const entry = (field: ObjectField, key: string) =>
  field.entries.find(([name]) => name === key)?.[1];
const isNumber = (field: LsystemField | undefined): field is ValueField & { value: number } =>
  field?.kind === "value" && typeof field.value === "number";
const keysAre = (field: ObjectField, keys: readonly string[]) =>
  field.entries.length === keys.length && keys.every((key) => isNumber(entry(field, key)));

/** `inner` lies at or under `outer`. */
const within = (outer: MeshSourcePath, inner: MeshSourcePath) =>
  outer.length <= inner.length && outer.every((step, i) => inner[i] === step);
export const samePath = (a: MeshSourcePath, b: MeshSourcePath) =>
  a.length === b.length && within(a, b);
/** The error when it lies at or under `path`: a field passes on only what concerns it. */
const errorIn = (context: FieldsContext, path: MeshSourcePath) =>
  context.error && within(path, context.error.path) ? context.error : null;

const NUMBER_TEXT = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/;

/** A drag's step: 1 for a whole number, else a hundredth of the value's order. */
function stepOf(token: string, value: number) {
  if (!/[.eE]/.test(token)) return 1;
  const order = value === 0 ? -2 : Math.floor(Math.log10(Math.abs(value))) - 2;
  return 10 ** Math.max(order, -6);
}

/** The decimals a step needs: 2 for 0.01. */
const decimalsOf = (step: number) => Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));

function FieldError({ message }: { message: string }) {
  return <span className="col-span-2 text-2xs text-destructive">{message}</span>;
}

/** A number: typed (kept while it is no number yet), or dragged on its label. */
function NumberInput(props: {
  label: string;
  field: ValueField & { value: number };
  set: FieldsContext["set"];
  inline?: boolean;
}) {
  const { token, value, path } = props.field;
  const [typed, setTyped] = useState<string | null>(null);
  const drag = useRef<{ readonly x: number; readonly start: number } | null>(null);
  const step = stepOf(token, value);
  const decimals = decimalsOf(step);
  const shown = typed ?? token;
  const invalid = typed !== null && !NUMBER_TEXT.test(typed.trim());
  const set = (next: number) => props.set([{ path, value: next }]);
  const label = (
    <span
      className="min-w-0 cursor-ew-resize truncate text-muted-foreground select-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = { x: event.clientX, start: value };
      }}
      onPointerMove={(event) => {
        const from = drag.current;
        if (!from) return;
        const scale = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
        const steps = Math.round((event.clientX - from.x) / 4);
        const next = Number((from.start + steps * step * scale).toFixed(decimals + 1));
        if (next !== value) set(next);
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
    >
      {props.label}
    </span>
  );
  const input = (
    <input
      className="h-6 w-full min-w-0 rounded border border-input bg-background px-1.5 font-mono text-xs tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-invalid:border-destructive"
      inputMode="decimal"
      spellCheck={false}
      aria-label={props.label}
      aria-invalid={invalid}
      value={shown}
      onChange={(event) => {
        const text = event.target.value;
        setTyped(text);
        if (NUMBER_TEXT.test(text.trim())) set(Number(text.trim()));
      }}
      onBlur={() => setTyped(null)}
    />
  );
  return props.inline ? (
    <span className="flex min-w-0 flex-1 items-center gap-1">
      {label}
      {input}
    </span>
  ) : (
    <>
      {label}
      {input}
    </>
  );
}

const channel = (value: number) =>
  Math.round(Math.min(Math.max(value, 0), 1) * 255)
    .toString(16)
    .padStart(2, "0");

/** One field: its label and its control, and the engine's error when it names this field. */
function Field(props: { name: string; field: LsystemField; context: FieldsContext }) {
  const gt = useGT();
  const { name, field, context } = props;
  const { path } = field;
  const error = context.error && samePath(path, context.error.path) ? context.error : null;
  const here = error ? <FieldError message={error.message} /> : null;
  const row = (control: React.ReactNode) => (
    <>
      <span className="min-w-0 truncate text-muted-foreground">{name}</span>
      {control}
      {here}
    </>
  );
  if (isNumber(field))
    return (
      <>
        <NumberInput label={name} field={field} set={context.set} />
        {here}
      </>
    );
  if (field.kind === "value") {
    const { value } = field;
    if (typeof value === "boolean")
      return (
        <>
          <label className="col-span-2 flex items-center gap-2 text-foreground">
            <Checkbox
              checked={value}
              onCheckedChange={(checked) => context.set([{ path, value: checked === true }])}
            />
            <span className="min-w-0 truncate">{name}</span>
          </label>
          {here}
        </>
      );
    if (typeof value === "string")
      return row(
        <input
          className="h-6 w-full min-w-0 rounded border border-input bg-background px-1.5 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          spellCheck={false}
          aria-label={name}
          value={value}
          onChange={(event) => context.set([{ path, value: event.target.value }])}
        />,
      );
    return row(<span className="font-mono text-muted-foreground">null</span>);
  }
  if (field.kind === "array") {
    if (!field.items.length)
      return row(
        <span className="text-muted-foreground">
          {gt("None. Add entries in the JSON tab.", { $context: "an empty list in a file" })}
        </span>,
      );
    return (
      <Group name={`${name} (${field.items.length})`} path={path} context={context}>
        {field.items.map((item, i) => (
          // oxlint-disable-next-line react/no-array-index-key -- a list entry's place in the file is its identity here.
          <Field key={i} name={`${i + 1}`} field={item} context={errorContextFor(context, item)} />
        ))}
      </Group>
    );
  }
  // A color: x, y, z and w from 0 to 1.
  if (keysAre(field, ["x", "y", "z", "w"])) {
    const channels = (["x", "y", "z", "w"] as const).map((key) => entry(field, key)!);
    const [x, y, z] = channels.map((part) => (isNumber(part) ? part.value : 0));
    return row(
      <span className="flex min-w-0 items-center gap-1">
        <input
          type="color"
          aria-label={gt("{name} color", { name })}
          className="h-6 w-8 shrink-0 cursor-pointer rounded border border-input bg-background p-0"
          value={`#${channel(x!)}${channel(y!)}${channel(z!)}`}
          onChange={(event) => {
            const hex = event.target.value;
            const part = (at: number) =>
              Number((parseInt(hex.slice(at, at + 2), 16) / 255).toFixed(10));
            context.set([
              { path: [...path, "x"], value: part(1) },
              { path: [...path, "y"], value: part(3) },
              { path: [...path, "z"], value: part(5) },
            ]);
          }}
        />
        {channels.map(
          (part, i) =>
            isNumber(part) && (
              <NumberInput
                key={part.path.at(-1) as string}
                inline
                label={"xyzw"[i]!}
                field={part}
                set={context.set}
              />
            ),
        )}
      </span>,
    );
  }
  // A range or a direction: x and y.
  if (keysAre(field, ["x", "y"]))
    return row(
      <span className="flex min-w-0 items-center gap-2">
        {(["x", "y"] as const).map((key) => {
          const part = entry(field, key);
          return (
            isNumber(part) && (
              <NumberInput key={key} inline label={key} field={part} set={context.set} />
            )
          );
        })}
      </span>,
    );
  // A mesh drawn inline: the JSON tab's, as the mesh preview edits its own files.
  const vertices = entry(field, "vertices");
  if (vertices?.kind === "array")
    return row(
      <span className="text-muted-foreground">
        {gt("An inline mesh, {count} vertices. Edit it in the JSON tab.", {
          count: vertices.items.length,
        })}
      </span>,
    );
  // A mesh file: its path.
  const filePath = entry(field, "filePath");
  if (
    filePath?.kind === "value" &&
    typeof filePath.value === "string" &&
    field.entries.every(([key]) => key.startsWith("filePath"))
  )
    return <Field name={name} field={filePath} context={errorContextFor(context, filePath)} />;
  return (
    <Group name={name} path={path} context={context}>
      <LsystemFields field={field} context={context} />
    </Group>
  );
}

/**
 * The context a part of the tree gets: the error only when it lies in that part. Elsewhere the
 * same object, so an error shown or gone draws again only the fields it concerns.
 */
const quiet = new WeakMap<FieldsContext["set"], FieldsContext>();
export function errorContextFor(context: FieldsContext, field: LsystemField): FieldsContext {
  if (errorIn(context, field.path)) return context;
  let none = quiet.get(context.set);
  if (!none) quiet.set(context.set, (none = { set: context.set, error: null }));
  return none;
}

/** A group of fields that opens and closes, opened when the engine refused a field in it. */
export function Group(props: {
  name: React.ReactNode;
  path: MeshSourcePath;
  context: FieldsContext;
  className?: string;
  children: React.ReactNode;
}) {
  const refused = errorIn(props.context, props.path) !== null;
  return (
    <details
      className={props.className ?? "col-span-2 rounded border border-border/60"}
      open={refused || undefined}
    >
      <summary className="cursor-pointer px-2 py-1 text-foreground select-none">
        {props.name}
      </summary>
      <div className="grid grid-cols-[minmax(7rem,40%)_1fr] items-center gap-x-3 gap-y-1 px-2 pb-2">
        {props.children}
      </div>
    </details>
  );
}

/** An object's fields in file order, those in `skip` left out. */
export function LsystemFields(props: {
  field: LsystemField;
  context: FieldsContext;
  skip?: readonly string[];
}) {
  if (props.field.kind !== "object") return null;
  return props.field.entries
    .filter(([key]) => !props.skip?.includes(key))
    .map(([key, item]) => (
      <Field key={key} name={key} field={item} context={errorContextFor(props.context, item)} />
    ));
}

/** The fields of an object as a grid: label, control. */
export function FieldGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(7rem,40%)_1fr] items-center gap-x-3 gap-y-1 text-2xs">
      {children}
    </div>
  );
}

/** The field at `key` of an object field. */
export const fieldAt = (field: LsystemField | null | undefined, key: string | number) =>
  field?.kind === "object" && typeof key === "string"
    ? entry(field, key)
    : field?.kind === "array" && typeof key === "number"
      ? field.items[key]
      : undefined;
