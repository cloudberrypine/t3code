/**
 * Fork: the Polyzonia mesh validator, run when the mesh preview saves. A file in a
 * polyzonia-rewrite checkout is checked with that checkout's `./dev mesh check`, a file in a
 * Polyzonia checkout with its `scripts/validate_mesh.py`.
 */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** As projects.writeFile allows. */
const MESH_PATH_MAX_LENGTH = 512;

export const PolyzoniaMeshValidateInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: Schema.NonEmptyString.check(Schema.isMaxLength(MESH_PATH_MAX_LENGTH)),
});
export type PolyzoniaMeshValidateInput = typeof PolyzoniaMeshValidateInput.Type;

export const PolyzoniaMeshFinding = Schema.Struct({
  severity: Schema.Literals(["error", "warning", "note"]),
  code: Schema.String,
  message: Schema.String,
});
export type PolyzoniaMeshFinding = typeof PolyzoniaMeshFinding.Type;

export const PolyzoniaMeshValidateResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("checked"),
    /** The command as run, from `root`, such as `./dev mesh check assets/meshes/Agouti.json`. */
    command: Schema.String,
    root: Schema.String,
    findings: Schema.Array(PolyzoniaMeshFinding),
  }),
  /** No validator for this file: not in a checkout that has one. Shown as a note. */
  Schema.Struct({ status: Schema.Literal("unavailable"), reason: Schema.String }),
  /** The validator ran but its answer could not be read. */
  Schema.Struct({
    status: Schema.Literal("failed"),
    command: Schema.String,
    reason: Schema.String,
  }),
]);
export type PolyzoniaMeshValidateResult = typeof PolyzoniaMeshValidateResult.Type;

export class PolyzoniaMeshValidateError extends Schema.TaggedError<PolyzoniaMeshValidateError>()(
  "PolyzoniaMeshValidateError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/** The mesh preview's save: written only while the file still holds `expected`. */
export const PolyzoniaMeshSaveInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: Schema.NonEmptyString.check(Schema.isMaxLength(MESH_PATH_MAX_LENGTH)),
  contents: Schema.String,
  /** The text the edits were made on. A file that holds anything else is left alone. */
  expected: Schema.String,
});
export type PolyzoniaMeshSaveInput = typeof PolyzoniaMeshSaveInput.Type;

export const PolyzoniaMeshSaveResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("saved") }),
  /** The file changed on disk since the edits began: its text now, or null once it is gone. */
  Schema.Struct({ status: Schema.Literal("changed"), contents: Schema.NullOr(Schema.String) }),
]);
export type PolyzoniaMeshSaveResult = typeof PolyzoniaMeshSaveResult.Type;

export class PolyzoniaMeshSaveError extends Schema.TaggedError<PolyzoniaMeshSaveError>()(
  "PolyzoniaMeshSaveError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
