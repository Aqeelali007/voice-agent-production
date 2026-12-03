import type { AgentSpec } from "@voice/agent-config";
import { createContext, useContext } from "react";
import { createStore, type StoreApi, useStore } from "zustand";

import type { Workflow } from "@/lib/flow/ops";

// The call flow editor's state: the agent's spec (the workflow is the part being edited) and whether
// there are unsaved changes. One store per open editor.

export type FlowState = {
  spec: AgentSpec;
  dirty: boolean;
  setWorkflow: (workflow: Workflow) => void;
  markSaved: () => void;
};

export function createFlowStore(spec: AgentSpec) {
  return createStore<FlowState>()((set) => ({
    spec,
    dirty: false,
    setWorkflow: (workflow) =>
      set((state) => ({ spec: { ...state.spec, workflow }, dirty: true })),
    markSaved: () => set({ dirty: false }),
  }));
}

export const FlowStoreContext = createContext<StoreApi<FlowState> | null>(null);

export function useFlow<T>(selector: (state: FlowState) => T): T {
  const store = useContext(FlowStoreContext);
  if (!store) throw new Error("useFlow needs a FlowStoreContext provider");
  return useStore(store, selector);
}
