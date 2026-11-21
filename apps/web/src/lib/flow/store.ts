import type { AgentSpec } from "@voice/agent-config";
import { createContext, useContext } from "react";
import { createStore, type StoreApi, useStore } from "zustand";

import type { Workflow } from "@/lib/flow/ops";

// The flow editor's state: the agent's spec (the workflow is the part being edited), what's
// selected, and whether there are unsaved changes. One store per open editor.

export type Selection = { kind: "node" | "edge"; id: string } | null;

export type FlowState = {
  spec: AgentSpec;
  selected: Selection;
  dirty: boolean;
  /** `dirty: false` for changes that aren't the user's (auto-layout on open). */
  setWorkflow: (workflow: Workflow, options?: { dirty?: boolean }) => void;
  select: (selection: Selection) => void;
  markSaved: () => void;
};

export function createFlowStore(spec: AgentSpec) {
  return createStore<FlowState>()((set) => ({
    spec,
    selected: null,
    dirty: false,
    setWorkflow: (workflow, { dirty = true } = {}) =>
      set((state) => ({
        spec: { ...state.spec, workflow },
        dirty: state.dirty || dirty,
        // A deleted step or connection can't stay selected.
        selected:
          state.selected &&
          (state.selected.kind === "node"
            ? workflow.nodes
            : workflow.edges
          ).some((item) => item.id === state.selected?.id)
            ? state.selected
            : null,
      })),
    select: (selected) => set({ selected }),
    markSaved: () => set({ dirty: false }),
  }));
}

export const FlowStoreContext = createContext<StoreApi<FlowState> | null>(null);

export function useFlow<T>(selector: (state: FlowState) => T): T {
  const store = useContext(FlowStoreContext);
  if (!store) throw new Error("useFlow needs a FlowStoreContext provider");
  return useStore(store, selector);
}
