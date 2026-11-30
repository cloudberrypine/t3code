/**
 * Polyzonia: the L-system view's fields, every one a file holds, read from the file itself. Each
 * change writes only that value's token (withLsystemValue), so a save keeps the file's form.
 * An inline mesh opens in the mesh editor, a mesh file (a `filePath`, or a split mesh's
 * `inlineFile`) in its own preview. Adding or removing entries is the JSON tab's.
 */
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import type { LsystemField } from "@t3tools/client-runtime/polyzonia-lsystem";
import { parsePolyzoniaMesh, type PolyzoniaMesh } from "@t3tools/client-runtime/polyzonia-mesh";
import type { MeshSourcePath } from "@t3tools/client-runtime/polyzonia-mesh-source";
import { isSplitMeshName } from "@t3tools/shared/polyzonia-mesh-home";

import { Checkbox } from "~/components/ui/checkbox";

import { MeshThumbnail } from "./MeshThumbnail";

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
  readonly actions: FieldActions;
  readonly error: { readonly path: MeshSourcePath; readonly message: string } | null;
}

/** What a field can do: change the document, and open a mesh. The same object while they stay. */
export interface FieldActions {
  readonly set: (edits: readonly FieldEdit[]) => void;
  /** Opens the inline mesh at the path in the mesh editor. */
  readonly openMesh: (path: MeshSourcePath) => void;
  /** The checkout's mesh files as a `filePath` names them, null when it cannot say. */
  readonly meshFiles: ReadonlySet<string> | null;
  /** Opens a mesh file a `filePath` names, null where nothing can open it. */
  readonly openMeshFile: ((filePath: string) => void) | null;
  /**
   * Each split mesh's text by its name (`Fern/Leaf.0.json`), as read live from the checkout: null
   * for one not there, none while it reads. Null where nothing reads files.
   */
  readonly splitMeshes: ReadonlyMap<string, string | null> | null;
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

/**
 * A number: typed (kept while it is no number yet, or one the file cannot hold, shown refused),
 * or dragged on its label.
 */
function NumberInput(props: {
  label: string;
  field: ValueField & { value: number };
  set: FieldActions["set"];
  inline?: boolean;
}) {
  const { token, value, path } = props.field;
  const [typed, setTyped] = useState<string | null>(null);
  const drag = useRef<{ readonly x: number; readonly start: number } | null>(null);
  const step = stepOf(token, value);
  const decimals = decimalsOf(step);
  const shown = typed ?? token;
  // Refused: no number, or one the draft did not take (past the file's decimals, or too large).
  const invalid =
    typed !== null && (!NUMBER_TEXT.test(typed.trim()) || Number(typed.trim()) !== value);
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
        const next = Number(text.trim());
        if (NUMBER_TEXT.test(text.trim()) && Number.isFinite(next)) set(next);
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

/** A text value, written as typed. */
function TextInput(props: {
  label: string;
  path: MeshSourcePath;
  value: string;
  set: FieldActions["set"];
}) {
  return (
    <input
      className="h-6 w-full min-w-0 rounded border border-input bg-background px-1.5 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      spellCheck={false}
      aria-label={props.label}
      value={props.value}
      onChange={(event) => props.set([{ path: props.path, value: event.target.value }])}
    />
  );
}

/** The JSON a field's tokens write: the text the mesh reader reads. */
function fieldText(field: LsystemField): string {
  if (field.kind === "value") return field.token;
  if (field.kind === "array") return `[${field.items.map(fieldText).join(",")}]`;
  return `{${field.entries.map(([key, item]) => `${JSON.stringify(key)}:${fieldText(item)}`).join(",")}}`;
}

/** Each inline mesh read once: a field no edit changed is the same object. */
const meshesRead = new WeakMap<LsystemField, PolyzoniaMesh | null>();
/**
 * The inline mesh the field holds (an object with `vertices`), null for one with nothing to draw
 * (empty, or no triangles), undefined for no inline mesh.
 */
function inlineMesh(field: LsystemField): PolyzoniaMesh | null | undefined {
  if (field.kind !== "object" || entry(field, "vertices")?.kind !== "array") return undefined;
  if (!meshesRead.has(field))
    meshesRead.set(field, parsePolyzoniaMesh("mesh.json", fieldText(field)));
  return meshesRead.get(field) ?? null;
}
const meshCount = (field: ObjectField) => {
  const vertices = entry(field, "vertices");
  return vertices?.kind === "array" ? vertices.items.length : 0;
};

/**
 * A mesh file a field names: `{"filePath": "meshes/Fern.json"}`, its marker beside it, or a split
 * mesh, `{"inlineFile": "Fern/Leaf.0.json"}` for assets/meshes/Fern/Leaf.0.json (text-formats
 * section 10, M3). `filePath` is the file as a `filePath` names it.
 */
function meshFile(field: LsystemField) {
  if (field.kind !== "object") return null;
  const filePath = entry(field, "filePath");
  if (
    filePath?.kind === "value" &&
    typeof filePath.value === "string" &&
    field.entries.every(([key]) => key.startsWith("filePath"))
  )
    return { path: filePath.path, value: filePath.value, filePath: filePath.value, split: false };
  const inlineFile = entry(field, "inlineFile");
  if (
    inlineFile?.kind === "value" &&
    typeof inlineFile.value === "string" &&
    field.entries.length === 1
  )
    return {
      path: inlineFile.path,
      value: inlineFile.value,
      filePath: `meshes/${inlineFile.value}`,
      split: true,
    };
  return null;
}

function MeshButton(props: {
  name: string;
  path: MeshSourcePath;
  mesh: PolyzoniaMesh;
  actions: FieldActions;
  caption?: string;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      aria-label={gt("Edit the mesh {name}", { name: props.caption ?? props.name })}
      className="flex w-fit flex-col items-center gap-0.5 rounded border border-border/60 bg-background p-1 text-muted-foreground hover:border-ring hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
      onClick={() => props.actions.openMesh(props.path)}
    >
      <MeshThumbnail mesh={props.mesh} size={48} />
      {props.caption && <span className="max-w-20 truncate">{props.caption}</span>}
    </button>
  );
}

/** Each split mesh's text read once, the last few kept: a file that did not change is the same mesh. */
const splitMeshesRead = new Map<string, PolyzoniaMesh | null>();
function splitMeshOf(name: string, text: string): PolyzoniaMesh | null {
  const key = `${name}\n${text}`;
  if (!splitMeshesRead.has(key)) {
    if (splitMeshesRead.size >= 64) splitMeshesRead.clear();
    splitMeshesRead.set(key, parsePolyzoniaMesh(name, text));
  }
  return splitMeshesRead.get(key) ?? null;
}

/**
 * A split mesh in the mesh's place, from its file as it is now: drawn as an inline mesh is, a
 * click opening its file, else what keeps it from being drawn. `inline` beside its name's input.
 */
function SplitMesh(props: {
  name: string;
  caption?: string;
  inline?: boolean;
  actions: FieldActions;
}) {
  const gt = useGT();
  const { splitMeshes, openMeshFile } = props.actions;
  const filePath = `meshes/${props.name}`;
  const text = isSplitMeshName(props.name) ? splitMeshes?.get(props.name) : undefined;
  const mesh = typeof text === "string" ? splitMeshOf(props.name, text) : null;
  if (mesh)
    return (
      <button
        type="button"
        aria-label={gt("Open the mesh {name}", { name: props.caption ?? props.name })}
        disabled={!openMeshFile}
        className="flex w-fit shrink-0 flex-col items-center gap-0.5 rounded border border-border/60 bg-background p-1 text-muted-foreground hover:border-ring hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
        onClick={() => openMeshFile?.(filePath)}
      >
        <MeshThumbnail mesh={mesh} size={props.inline ? 24 : 48} />
        {props.caption && <span className="max-w-20 truncate">{props.caption}</span>}
      </button>
    );
  const status = !isSplitMeshName(props.name) ? (
    <span className="shrink-0 text-destructive">
      {gt("Not a split mesh's name", { $context: "an L-system's inlineFile, Plant/File.json" })}
    </span>
  ) : !splitMeshes ? (
    <MeshFileLink filePath={filePath} actions={props.actions} />
  ) : text === null ? (
    <span className="shrink-0 text-muted-foreground">
      {gt("Not in this checkout", { $context: "a mesh file the L-system names" })}
    </span>
  ) : text === undefined ? null : (
    <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
      {gt("A mesh of no triangles", { $context: "a mesh file with nothing to draw" })}
      {openMeshFile && (
        <button
          type="button"
          className="text-primary underline-offset-2 hover:underline"
          onClick={() => openMeshFile(filePath)}
        >
          {gt("Open", { $context: "open a mesh file" })}
        </button>
      )}
    </span>
  );
  if (props.inline) return status;
  return (
    <span className="flex flex-col gap-0.5 rounded border border-border/60 bg-background px-1.5 py-1">
      <span className="font-mono text-foreground">{props.name}</span>
      <span className="flex items-center gap-2 text-muted-foreground">
        {props.caption}
        {status}
      </span>
    </span>
  );
}

function MeshFileLink(props: { filePath: string; actions: FieldActions }) {
  const gt = useGT();
  const { meshFiles, openMeshFile } = props.actions;
  if (meshFiles && !meshFiles.has(props.filePath))
    return (
      <span className="shrink-0 text-muted-foreground">
        {gt("Not in this checkout", { $context: "a mesh file the L-system names" })}
      </span>
    );
  if (!openMeshFile) return null;
  return (
    <button
      type="button"
      className="shrink-0 text-primary underline-offset-2 hover:underline"
      onClick={() => openMeshFile(props.filePath)}
    >
      {gt("Open", { $context: "open a mesh file" })}
    </button>
  );
}

/** A branch type's meshes at the top of its card: each inline one drawn, each file named. */
export function MeshStrip(props: { branch: LsystemField; context: FieldsContext }) {
  const found: {
    field: LsystemField;
    mesh: PolyzoniaMesh | null;
    file: ReturnType<typeof meshFile>;
  }[] = [];
  const walk = (field: LsystemField) => {
    const mesh = inlineMesh(field);
    const file = meshFile(field);
    if (mesh !== undefined || file) {
      if (mesh || file) found.push({ field, mesh: mesh ?? null, file });
      return;
    }
    if (field.kind === "array") field.items.forEach(walk);
    if (field.kind === "object") for (const [, item] of field.entries) walk(item);
  };
  walk(props.branch);
  if (!found.length) return null;
  const caption = (field: LsystemField) =>
    field.path
      .slice(props.branch.path.length)
      .filter((step) => step !== "mesh")
      .map((step) => (typeof step === "number" ? `${step + 1}` : step))
      .join(" ");
  return (
    <div className="col-span-2 flex flex-wrap items-start gap-2 pb-1">
      {found.map(({ field, mesh, file }) =>
        mesh ? (
          <MeshButton
            key={field.path.join(".")}
            name={caption(field)}
            caption={caption(field)}
            path={field.path}
            mesh={mesh}
            actions={props.context.actions}
          />
        ) : file!.split ? (
          <SplitMesh
            key={field.path.join(".")}
            name={file!.value}
            caption={caption(field)}
            actions={props.context.actions}
          />
        ) : (
          <span
            key={field.path.join(".")}
            className="flex flex-col gap-0.5 rounded border border-border/60 bg-background px-1.5 py-1"
          >
            <span className="font-mono text-foreground">{file!.value}</span>
            <span className="flex items-center gap-2 text-muted-foreground">
              {caption(field)}
              <MeshFileLink filePath={file!.filePath} actions={props.context.actions} />
            </span>
          </span>
        ),
      )}
    </div>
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
  // A colour's or a range's parts share its row: an error at one of them shows there too.
  const grouped =
    field.kind === "object" && (keysAre(field, ["x", "y", "z", "w"]) || keysAre(field, ["x", "y"]));
  const error =
    context.error &&
    (grouped ? within(path, context.error.path) : samePath(path, context.error.path))
      ? context.error
      : null;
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
        <NumberInput label={name} field={field} set={context.actions.set} />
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
              onCheckedChange={(checked) =>
                context.actions.set([{ path, value: checked === true }])
              }
            />
            <span className="min-w-0 truncate">{name}</span>
          </label>
          {here}
        </>
      );
    if (typeof value === "string")
      return row(<TextInput label={name} path={path} value={value} set={context.actions.set} />);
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
            context.actions.set([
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
                set={context.actions.set}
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
              <NumberInput key={key} inline label={key} field={part} set={context.actions.set} />
            )
          );
        })}
      </span>,
    );
  // A mesh drawn inline: a click opens it in the mesh editor.
  const mesh = inlineMesh(field);
  if (mesh !== undefined)
    return row(
      mesh ? (
        <MeshButton name={name} path={path} mesh={mesh} actions={context.actions} />
      ) : (
        <span className="text-muted-foreground">
          {meshCount(field)
            ? gt("A mesh of no triangles. Edit it in the JSON tab.")
            : gt("No mesh", { $context: "an L-system's empty mesh" })}
        </span>
      ),
    );
  // A mesh file: its path, and a link to it.
  const file = meshFile(field);
  if (file) {
    const fileError =
      context.error && samePath(file.path, context.error.path) ? context.error : null;
    return (
      <>
        <span className="min-w-0 truncate text-muted-foreground">{name}</span>
        <span className="flex min-w-0 items-center gap-2">
          <TextInput label={name} path={file.path} value={file.value} set={context.actions.set} />
          {file.split ? (
            <SplitMesh inline name={file.value} actions={context.actions} />
          ) : (
            <MeshFileLink filePath={file.filePath} actions={context.actions} />
          )}
        </span>
        {fileError ? <FieldError message={fileError.message} /> : here}
      </>
    );
  }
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
const quiet = new WeakMap<FieldActions, FieldsContext>();
export function errorContextFor(context: FieldsContext, field: LsystemField): FieldsContext {
  if (errorIn(context, field.path)) return context;
  let none = quiet.get(context.actions);
  if (!none) quiet.set(context.actions, (none = { actions: context.actions, error: null }));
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
