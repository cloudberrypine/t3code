import { createWorkspaceConnectionAtoms as createSharedWorkspaceConnectionAtoms } from "@t3tools/client-runtime/state/workspace";
import { Atom } from "effect/reactivity";

// PolyCode: computer sections list saved environments, so they survive a reconnect.
export function createWorkspaceConnectionAtoms(
  input: Parameters<typeof createSharedWorkspaceConnectionAtoms>[0],
) {
  const atoms = createSharedWorkspaceConnectionAtoms(input);
  const sidebarEnvironmentsAtom = atoms.environmentsAtom.pipe(
    Atom.map((environments) => environments.filter((environment) => environment.isEnabled)),
    Atom.withLabel("mobile:sidebar-environments"),
  );
  return { ...atoms, sidebarEnvironmentsAtom };
}
