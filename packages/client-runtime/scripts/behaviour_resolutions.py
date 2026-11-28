"""Polyzonia: every name the behaviour compiler resolves, and where it resolves to, for PolyCode's
go-to-definition corpus test (src/behaviourNavigation.corpus.test.ts).

The compiler (tools/behc in the engine's checkout) prints no symbol table, so this runs its own
checker over every program the build compiles (driver.program_files) with every library state and
fn checked whole (check.library_whole's mode), and reads what it resolved: the annotations it leaves
on the syntax tree (`k` and `ref` on names, fields and calls) and the lookups it makes by name
(states, failures, refusals, events, runs, enum values, types). Nothing is guessed from the text but
the column of a definition on its line, which the compiler keeps only by line.

    python3 -B behaviour_resolutions.py <polyzonia-rewrite checkout>

prints JSON: {"uses": [{file, line, name, form, kind, targets: [[file, line], ...]}], "errors": [...],
"skipped": [...], "tree": [...], "findings": [...]}: an error is a program the build compiles that
did not check, a skipped one a fixture of behaviours/tests/ok. "tree" holds each `// State tree`
entry with its column and its state, "findings" each entry that names no state, "natives" each
binding declaration's C function and where the C defines it.
`form` says which token on the line is meant: "name" a bare or qualified name (the click on its last
part), "qualifier" the `Lib` of `Lib::x`, "field" a name after `.`, "designator" a `.field = e`. The
engine's checkout is only read: run it with -B so no bytecode is written there."""

import json
import os
import re
import sys
from pathlib import Path


def main():
    root = Path(sys.argv[1]).resolve()
    os.chdir(root)
    sys.path.insert(0, str(root / "tools"))
    from behc import driver
    from behc.check import Checker
    from behc.syntax import parse_program
    from behc.tree import (BehError, Node, TypeRef, Name, Field, CallExpr, Arg, Send, ParamEntry, MemoryEntry,
                           BindNames, Unit, For, Local, Param, Accept)

    lines_of = {}

    def text_lines(path):
        if path not in lines_of:
            try:
                lines_of[path] = Path(path).read_text().split("\n")
            except OSError:
                lines_of[path] = []
        return lines_of[path]

    def loc(where):
        path, line = where.rsplit(":", 1)
        return os.path.normpath(path), int(line)

    def word_line(where, word, limit=40):
        """The line of `word` at or after `where`: the compiler keeps a declaration's first line, and a
        list (`refusal { A,\n B };`) or a block runs on."""
        path, line = loc(where)
        rows = text_lines(path)
        pattern = re.compile(r"(?<![\w:])" + re.escape(word) + r"(?!\w)")
        for i in range(line - 1, min(len(rows), line - 1 + limit)):
            code = rows[i].split("//", 1)[0]
            if pattern.search(code):
                return [path, i + 1]
        return [path, line]

    def block_line(unit, word):
        """The line of a unit's `params {` or `memory {`, else the unit's own line."""
        path, line = loc(unit.where)
        rows = text_lines(path)
        pattern = re.compile(r"^\s*" + word + r"\s*\{")
        for i in range(line - 1, len(rows)):
            if pattern.search(rows[i]):
                return [path, i + 1]
        return [path, line]

    uses = {}

    sound_sites = {}

    def sound_site(name):
        """Where the sound list names a one-shot's first file (sounds.py reads the list, grouped by
        gen.py's audio_sounds): its line in assets/external.txt."""
        if not sound_sites:
            from devtool import gen
            rows = text_lines(gen.EXTERNAL_LIST)
            _, entries = gen.read_external("\n".join(rows), gen.EXTERNAL_LIST)
            line_of = {row.split("\t", 1)[0].strip(): n + 1 for n, row in enumerate(rows)}
            for kind, key, files in gen.audio_sounds(entries):
                if kind == "oneshot":
                    sound_sites[key] = [gen.EXTERNAL_LIST, line_of["assets/" + files[0]]]
        return sound_sites.get(name)

    def module_site(module):
        """An input's engine module: its C file in src/ (syntax.py: "a C file in src/, without its .c")."""
        found = sorted(str(p) for p in Path("src").rglob(module + ".c"))
        return [found[0], 1] if found else None

    def record(where, name, form, kind, target, seek=False):
        """`seek`: the name the node holds may stand on a later line of its statement (a guard
        `if (!x) {\n fail F; }` keeps the `if`'s line)."""
        if not where or target is None:
            return
        path, line = word_line(where, name, 8) if seek else loc(where)
        if not path.endswith(".beh") or path.startswith("/"):
            return  # a file outside the checkout (check_library_file's temporary program)
        key = (path, line, name, form)
        entry = uses.setdefault(key, {"kind": kind, "targets": set()})
        entry["targets"].add(tuple(target))

    def record_qualifier(checker, where, name):
        if "::" not in name:
            return
        ns = name.rsplit("::", 1)[0]
        unit = checker.units.get(ns)
        if unit is not None:
            record(where, ns, "qualifier", "unit", list(loc(unit.where)))

    def unit_of(checker, name):
        return checker.units.get(name)

    def param_site(unit, name):
        for e in unit.params:
            if e.path == [name]:
                return word_line(e.where, name)
        return None

    def memory_site(unit, name):
        for e in unit.memory:
            if e.name == name:
                return word_line(e.where, name)
        return None

    def field_site(fields, name):
        for f in fields:
            if f.name == name:
                return word_line(f.where, name)
        return None

    def enum_value_site(checker, key, value):
        decl = checker.enums.get(key)
        return word_line(decl.where, value) if decl is not None else None

    def names_site(checker, kind, name):
        for b in checker.program.bindings:
            if isinstance(b, BindNames) and b.kind == kind and name in b.names:
                return word_line(b.where, name)
        return None

    def type_site(checker, ref, t):
        if t is None or not isinstance(t, tuple):
            return None
        kind = t[0]
        if kind == "enum":
            decl = checker.enums.get(t[1])
            return word_line(decl.where, t[1].rsplit("::", 1)[-1]) if decl is not None else None
        if kind == "struct":
            return word_line(checker.bstructs[t[1]].where, t[1])
        if kind == "message":
            return word_line(checker.events[t[1]].where, t[1])
        if kind in ("params", "memory"):
            unit = checker.units[t[1]]
            return block_line(unit, kind)
        return None

    def instrument(checker):
        def wrap(name, after):
            original = getattr(checker, name)

            def wrapped(*args, **kwargs):
                result = original(*args, **kwargs)
                try:
                    after(result, *args, **kwargs)
                except Exception as error:  # the oracle never changes what the compiler does
                    print(f"oracle: {name}: {error!r}", file=sys.stderr)
                return result
            setattr(checker, name, wrapped)

        def state(st, name, unit, where):
            record(where, name, "name", "state", word_line(st.decl.where, st.decl.name), seek=True)
            record_qualifier(checker, word_line(where, name, 8)[0] + ":" + str(word_line(where, name, 8)[1]), name)
        wrap("resolve_state", state)
        wrap("failure", lambda _r, name, where: record(where, name, "name", "failure",
                                                        names_site(checker, "failure", name), seek=True))
        wrap("refusal", lambda _r, name, where: record(where, name, "name", "refusal",
                                                        names_site(checker, "refusal", name), seek=True))
        wrap("event_named", lambda ev, name, where: record(where, name, "name", "event",
                                                            word_line(ev.where, ev.name), seek=True))
        wrap("run_named", lambda run, name, unit, where: record(where, name, "name", "run",
                                                                 word_line(run.where, run.name), seek=True))

        def enum_value(hit, name, want, where):
            if hit and where:
                record(where, name, "name", "enum value", enum_value_site(checker, hit[0], hit[1]), seek=True)
        wrap("enum_value_named", enum_value)

        def type_of(t, ref, *args, **kwargs):
            if isinstance(ref, TypeRef):
                record(ref.where, ref.name, "name", "type", type_site(checker, ref, t))
                record_qualifier(checker, ref.where, ref.name)
        wrap("type_of", type_of)

    def walk(node, seen, visit):
        if id(node) in seen:
            return
        seen.add(id(node))
        if isinstance(node, list):
            for item in node:
                walk(item, seen, visit)
            return
        if not isinstance(node, Node):
            return
        visit(node)
        for value in vars(node).values():
            if isinstance(value, (list, Node)):
                walk(value, seen, visit)

    def annotations(checker):
        def visit(node):
            if isinstance(node, Name):
                k, ref = getattr(node, "k", None), getattr(node, "ref", None)
                if k == "var" and ref is not None:
                    record(node.where, node.name, "name", "variable", word_line(ref.where, ref.name))
                elif k == "enum":
                    record(node.where, node.name, "name", "enum value", enum_value_site(checker, ref[0], ref[1]))
                    record_qualifier(checker, node.where, node.name)
                elif k == "const":
                    record(node.where, node.name, "name", "const", word_line(ref.where, ref.name))
                elif k == "refusal":
                    record(node.where, node.name, "name", "refusal", names_site(checker, "refusal", ref))
                elif k == "state":
                    record(node.where, node.name, "name", "state", word_line(ref.decl.where, ref.decl.name))
                    record_qualifier(checker, node.where, node.name)
                elif k == "run":
                    record(node.where, node.name, "name", "run", word_line(ref.where, ref.name))
                elif k == "sound":
                    record(node.where, node.name, "name", "sound", sound_site(node.name))
            elif isinstance(node, Accept) and getattr(node, "var", None) is not None:
                # `accept activity`: a request helper's state parameter (check.py's accept).
                record(node.where, node.state, "name", "variable", word_line(node.var.where, node.var.name), seek=True)
            elif isinstance(node, CallExpr):
                k, ref = getattr(node, "k", None), getattr(node, "ref", None)
                func = node.func
                params = None
                if k == "fn":
                    record(func.where, func.name, "name", "fn", word_line(ref.decl.where, ref.decl.name))
                    record_qualifier(checker, func.where, func.name)
                    params = ref.decl.params
                elif k in ("binding", "condition"):
                    record(func.where, func.name, "name", "binding", word_line(ref.where, ref.name))
                    record_qualifier(checker, func.where, func.name)
                    params = ref.params
                elif k == "struct_lit":
                    record(func.where, func.name, "name", "struct", word_line(ref.where, ref.name))
                    params = ref.fields
                elif k == "run_mode":
                    run, mode = ref
                    record(func.where, mode.name, "field", "run mode", word_line(mode.where, mode.name))
                    params = mode.params
                for arg in node.args:
                    if isinstance(arg, Arg) and arg.name and params is not None:
                        record(arg.where, arg.name, "designator", "parameter", field_site(params, arg.name))
            elif isinstance(node, Field):
                k, ref = getattr(node, "k", None), getattr(node, "ref", None)
                obj = node.obj
                if k == "params" and ref is not None:
                    record(node.where, node.name, "field", "param", param_site(ref, node.name))
                elif k == "memory" and ref is not None:
                    record(node.where, node.name, "field", "memory", memory_site(ref, node.name))
                elif k in ("run_field", "run_read"):
                    record(node.where, node.name, "field", "run field", word_line(ref[1].where, ref[1].name))
                elif k == "run_target":
                    record(node.where, node.name, "field", "run target", word_line(ref.where, "keeps_target"))
                elif k == "message_field":
                    record(node.where, node.name, "field", "event field", field_site(ref.fields, node.name))
                elif k == "struct":
                    t = getattr(obj, "ty", None)
                    if t and t[0] == "struct":
                        record(node.where, node.name, "field", "struct field",
                               field_site(checker.bstructs[t[1]].fields, node.name))
                if isinstance(obj, Name) and getattr(obj, "k", None) == "run":
                    record(obj.where, obj.name, "name", "run", word_line(obj.ref.where, obj.ref.name))
            elif isinstance(node, Send):
                ev = checker.events.get(node.event)
                if ev is not None:
                    for arg in node.args:
                        if isinstance(arg, Arg) and arg.name:
                            record(arg.where, arg.name, "designator", "event field", field_site(ev.fields, arg.name))
            elif isinstance(node, ParamEntry) and len(node.path) > 1:
                unit = next((u for u in checker.program.units if node in u.params), None)
                if unit is None:
                    return
                fields = unit.param_fields
                for i, part in enumerate(node.path):
                    t = fields.get(part)
                    if i > 0:
                        record(node.where, part, "designator", "param", site_in(prev, part))
                    if t is None:
                        break
                    prev = t
                    if t[0] == "params":
                        fields = checker.units[t[1]].param_fields
                    elif t[0] == "struct":
                        fields = dict(checker.structs[t[1]])
                    else:
                        break
            if isinstance(node, (ParamEntry, MemoryEntry)):
                # An initializer's enum value: const_value resolves it and leaves no annotation.
                value = node.value if isinstance(node, ParamEntry) else node.init
                unit = next((u for u in checker.program.units if node in u.params or node in u.memory), None)
                if isinstance(value, Name) and unit is not None:
                    declared = node.decl if isinstance(node, ParamEntry) else node.type
                    want = None
                    try:
                        want = checker.type_of(declared, unit) if declared is not None else None
                    except BehError:
                        pass
                    hit = checker.enum_value_named_soft(value.name, want) if want and want[0] == "enum" else None
                    key = value.name if value.name in checker.enum_values else \
                        f"{unit.name}::{value.name}" if f"{unit.name}::{value.name}" in checker.enum_values else None
                    hit = hit or (checker.enum_values[key] if key else None)
                    if hit:
                        record(value.where, value.name, "name", "enum value", enum_value_site(checker, hit[0], hit[1]))
            if isinstance(node, Unit):
                for run in node.requires:
                    if run in checker.runs:
                        record(node.where, run, "name", "run", word_line(checker.runs[run].where, run))
                for module in node.uses:
                    path, line = word_line(node.where, module, 400)
                    record(f"{path}:{line}", module, "name", "module", names_site(checker, "use", module))

        def site_in(t, part):
            if t[0] == "params":
                return param_site(checker.units[t[1]], part)
            if t[0] == "struct":
                return field_site(checker.bstructs[t[1]].fields, part)
            return None

        walk([checker.program.units, checker.program.bindings], set(), visit)
        # `condition c(entity who) wakes push(who.Life)`: the parameter, and the input it names.
        for cond in checker.conds.values():
            for inp, who in cond.pushes:
                if inp in checker.inputs:
                    record(cond.where, inp, "field", "input", word_line(checker.inputs[inp].where, inp), seek=True)
                if who != "self":
                    record(cond.where, who, "name", "parameter", word_line(cond.where, who), seek=True)
        # `input { Life from sim_behaviour_rt }`: the module that fires it.
        for inp in checker.inputs.values():
            path, line = word_line(inp.where, inp.module)
            record(f"{path}:{line}", inp.module, "name", "input module", module_site(inp.module))

    tree_name = re.compile(r"[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*")

    def state_tree(path):
        """A `// State tree` comment's entries, [line, column, name, scope], read as the comment is
        written (the compiler skips comments): a root at the first entry's indent (2 spaces or more, past
        the comment's prose), a child after
        `|-- ` or `` `-- `` (4 columns a level), a list `A, B`, each name before its markers and
        words. A child's scope is its nearest qualified ancestor's library, else "" (the file's)."""
        entries, active, base, parents = [], False, -1, []
        for n, text in enumerate(text_lines(path)):
            if re.match(r"\s*//\s*State tree\b", text):
                active, base, parents = True, -1, []
                continue
            if not active:
                continue
            m = re.match(r"(\s*)//(.*?)\r?$", text)
            if not m or (not m.group(2).strip() and base >= 0):
                active = False
                continue
            body = m.group(2)
            prefix = re.match(r"[ |`-]*", body).group(0)
            root = set(prefix) <= {" "} and (len(prefix) == base or base < 0 and len(prefix) >= 2)
            col = len(prefix)
            name = tree_name.match(body, col) if root or prefix.endswith("-- ") else None
            if not name:
                continue
            if base < 0:
                base = len(prefix)
            depth = (len(prefix) - base) // 4
            parent = parents[depth - 1] if 0 < depth <= len(parents) else None
            scope = "" if parent is None else parent[0].rsplit("::", 1)[0] if "::" in parent[0] else parent[1]
            while name:
                entries.append([n + 1, len(m.group(1)) + 2 + col, name.group(0), scope])
                parents[depth:] = [(name.group(0), scope)]
                col = name.end()
                comma = re.compile(r",\s*").match(body, col)
                if not comma:
                    break
                col = comma.end()
                name = tree_name.match(body, col)
        return entries

    tree_uses, findings = [], []
    natives = {}
    from behc.emit_c import binding_symbol
    from behc.behtypes import snake

    def native_entries(checker):
        """Each binding declaration's C function, named as emit_c.py names it (binding_fn,
        condition_fn, solver_fn, run_fn), at the declaration's name."""
        def add(where, name, cname):
            path, line = word_line(where, name, 8)
            if path.endswith(".beh") and not path.startswith("/"):
                natives[(path, line, name)] = cname
        for b in checker.bfns.values():
            add(b.where, b.name, binding_symbol(b, snake(b.name)))
        for c in checker.conds.values():
            add(c.where, c.name, binding_symbol(c, f"cond_{snake(c.name)}"))
            for solver in c.solves:
                add(c.where, solver, binding_symbol(c, f"solve_{snake(solver)}"))
        # `router { handle };`: the glue the program's C defines (check.py's declare_router).
        import beh_layout
        for b in checker.program.bindings:
            if isinstance(b, BindNames) and b.kind == "router":
                stem = beh_layout.stem(checker.program.path)
                for name, where in zip(b.names, b.wheres):
                    add(where, name, f"beh_{stem}_route_{name}")
        for r in checker.runs.values():
            for m in r.modes:
                add(m.where, m.name, binding_symbol(r, f"{snake(r.type)}_{snake(m.name)}"))
            for f in [*r.fields, *r.reads]:
                add(f.where, f.name, binding_symbol(r, f"{snake(r.type)}_{snake(f.name)}"))

    def tree_entries(checker, path):
        """Each entry resolved as check.py's resolve_state resolves `transition` where it is called:
        `Lib::S` in library Lib, `S` in its scope, else in the file's unit after the tree."""
        for line, column, name, scope in state_tree(path):
            if "::" in name:
                unit, last = name.rsplit("::", 1)
                lib = checker.units.get(unit)
                if lib is None or lib.kind != "library":
                    findings.append({"file": path, "line": line, "name": name, "reason": f"no library {unit}"})
                    continue
            else:
                unit, last = scope, name
                if not unit:
                    after = [(loc(u.where)[1], u.name) for u in checker.units.values()
                             if loc(u.where)[0] == path and loc(u.where)[1] > line]
                    unit = min(after)[1] if after else ""
            st = checker.state_by.get((unit, last))
            if st is None:
                findings.append({"file": path, "line": line, "name": name,
                                 "reason": f"no state {last} in {unit or 'the file'}"})
                continue
            tree_uses.append({"file": path, "line": line, "column": column, "name": name, "scope": scope,
                              "targets": [word_line(st.decl.where, st.decl.name)]})

    errors = []
    programs = [str(p) for p in driver.program_files()]
    # The compiler's own fixtures that must compile (behaviours/tests/ok), each a program of its
    # own; behaviours/tests/errors holds the ones that must not.
    programs += sorted(str(p) for p in Path("behaviours/tests/ok").rglob("*.beh") if str(p) not in programs)
    skipped = []  # fixtures that do not check here (one includes a file the build generates)
    built = {str(p) for p in driver.program_files()}
    for rel in programs:
        failed = errors if rel in built else skipped
        try:
            program = parse_program(Path(rel), rel)
        except BehError as error:
            failed.append(f"{rel}: {error}")
            continue
        if not any(u.kind == "behaviour" for u in program.units):
            continue
        for whole in (True, False):
            try:
                program = parse_program(Path(rel), rel)
                checker = Checker(program, None, whole=whole)
                instrument(checker)
                checker.read_bindings()
                checker.read_unit_types()
                checker.run()
                annotations(checker)
                tree_entries(checker, rel)
                native_entries(checker)
                break
            except BehError as error:
                if not whole:
                    failed.append(f"{rel}: {error}")
    # Trees in files no program above is: the compiler's own fixtures (tools/behc/tests).
    for path in sorted(str(p) for p in Path(".").rglob("*.beh")):
        if path in programs or path.startswith("build/") or not any(
                re.match(r"\s*//\s*State tree\b", row) for row in text_lines(path)):
            continue
        for whole in (True, False):
            try:
                checker = Checker(parse_program(Path(path), path), None, whole=whole)
                checker.read_bindings()
                checker.read_unit_types()
                checker.run()
                tree_entries(checker, path)
                break
            except BehError as error:
                if not whole:
                    skipped.append(f"{path}: {error}")
    # Where the C defines each function (src/, and the .c beside a bindings file or a program,
    # beh_layout.bindings_c): a line that names it before `(` and is no declaration.
    defined = {}
    wanted = set(natives.values())
    def code_rows(path):
        """The file's lines with comments blanked: a commented-out body is no definition."""
        text = "\n".join(text_lines(path))
        text = re.sub(r"/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group()), text, flags=re.S)
        return [re.sub(r"//.*", "", row) for row in text.split("\n")]

    for path in sorted(p for p in Path(".").rglob("*.c") if p.parts[0] not in ("build", "external")):
        for n, row in enumerate(code_rows(str(path))):
            m = re.match(r"^(?:[\w ]*[ *])?(beh_\w+)\s*\(", row)
            if m and m.group(1) in wanted and not row.rstrip().endswith(";"):
                defined.setdefault(m.group(1), [str(path), n + 1])
    native_out = [{"file": f, "line": l, "name": n, "c": c, "defined": defined.get(c)}
                  for (f, l, n), c in sorted(natives.items())]
    out = [{"file": f, "line": l, "name": n, "form": form, "kind": v["kind"],
            "targets": sorted([list(t) for t in v["targets"]])}
           for (f, l, n, form), v in sorted(uses.items())]
    json.dump({"programs": len(programs), "uses": out, "errors": errors, "skipped": skipped,
               "tree": tree_uses, "findings": findings, "natives": native_out}, sys.stdout, indent=None)


if __name__ == "__main__":
    main()
