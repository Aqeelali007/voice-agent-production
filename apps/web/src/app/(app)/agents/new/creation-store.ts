import { createStore } from "zustand";

import {
  createAgentAction,
  type CreationReply,
  creationStateAction,
  generateAgentAction,
  savePromptAction,
  saveProgressAction,
} from "@/app/(app)/agents/new/actions";
import { needsRefresh } from "@/app/(app)/agents/new/request-error";
import { LONGEST_ANSWER, promptProblem } from "@/lib/creation";
import { same } from "@/lib/versions";
import type { Answers } from "@/server/builder/schemas";
import type { CreationInputs, CreationState } from "@/server/creation/creation";

// What /agents/new shows, and everything it sends. Requests go one at a time, each with the revision the last
// reply gave, so this page never makes itself out of date. What's typed here is kept apart from what's saved,
// so a reply never replaces it. When a request fails its result isn't known, so the saved state is read
// before anything else is sent, and only edits are sent again without a click. An edit that can't be saved, or
// that the owner left without saving, is put aside until they decide. Nothing is sent by itself while the page
// is left, while a request is stuck, or once the page needs refreshing.

export type Answer = Answers[string];
export type Field = "inputs" | "prompt" | `answer:${string}`;
type Value = CreationInputs | Answer | string;
type Edit = { value: Value; dirty: boolean }; // dirty until it's saved
type Action = "generate" | "next" | "skip" | "back" | "restore" | "create";

/** Something typed here that wasn't saved or used, and why. */
export type Aside = { field: Field; label: string; value: Value; why: string };

export type Creation = {
  sessionId: string | null; // null until the first Generate
  server: CreationState | null; // the latest saved state; null until it's loaded
  edits: Partial<Record<Field, Edit>>; // what's typed here
  aside: Aside[];
  acting: Action | null; // the button being handled; nothing else can be changed until it's done
  saving: boolean;
  abandoned: boolean; // the owner chose to leave without saving, so edits made before that wait for them
  stopped: string | null; // why nothing is sent by itself: a request is stuck, or the page needs refreshing
  error: string | null;
  saveError: string | null;
};

export const PAUSE_MS = 800;
export const RETRY_MS = 5000;
export const CHECK_MS = 3000;
/** How long a reply may take. Generate only starts its run, so it doesn't need long either. */
export const REPLY_MS = 20_000;
export const START_MS = 30_000; // Generate and Create, which do more

export const OFFLINE =
  "Couldn't reach the server. Check your connection, then try again.";
export const NOT_YET =
  "Not saved yet: couldn't reach the server. Trying again…";
export const CANT_CHECK =
  "Couldn't reach the server. This page will keep checking.";
export const NEWER =
  "Something else was saved first, so this page now shows the latest. Check it before you go on.";
export const CHECK_AGAIN =
  "The agent hasn't been created, because something else was saved first. Check it below, then click Create Agent again.";
export const STUCK =
  "The server is taking too long to answer. Copy any unsaved text, then refresh this page.";
export const LEFT_FIRST =
  "You left this page before that was done, so it wasn't. Check the page, then try again.";
export const DECIDE_FIRST =
  "First choose what to do with the text that wasn't saved, shown above.";

/** Why something was put aside. */
export const CHANGED =
  "This was changed somewhere else while you were editing it here.";
export const LEFT = "You left this page without saving this.";
export const NOT_USED =
  "The agent is being made, or was made, from a different description, so yours wasn't used.";
export const MAYBE_USED =
  "The reply was lost, so this page can't tell whether the agent was made from this. To check, go back to the description.";

export const NO_INPUTS: CreationInputs = {
  type: null,
  description: "",
  language: null,
};
const NO_ANSWER: Answer = { skipped: false, options: [], text: "" };
const SKIPPED: Answer = { skipped: true, options: [], text: "" };

const revisionOf = (state: CreationState | null) =>
  state && "revision" in state ? state.revision : 0;
const positionOf = (state: CreationState | null) =>
  state && "position" in state ? state.position : 0;

/** A value as the server saves it. */
const clean = (value: Value): Value =>
  typeof value === "string"
    ? value.trim()
    : "description" in value
      ? { ...value, description: value.description.trim() }
      : { ...value, text: value.text.trim() };

/** A field's saved value, or undefined if the state's step doesn't have that field. */
function savedIn(state: CreationState | null, field: Field): Value | undefined {
  if (field === "inputs")
    return state?.stage === "prompt"
      ? state.inputs
      : state?.stage === "not_found"
        ? NO_INPUTS
        : undefined;
  if (field === "prompt")
    return state?.stage === "review" ? state.prompt : undefined;
  const id = field.slice("answer:".length);
  if (state?.stage !== "questions" || !state.questions.some((q) => q.id === id))
    return undefined;
  // hasOwn: an id can be the name of something every object has, like "constructor"
  return Object.hasOwn(state.answers, id) ? state.answers[id] : NO_ANSWER;
}

function labelOf(state: CreationState | null, field: Field) {
  if (field === "inputs") return "Your description";
  if (field === "prompt") return "Your prompt";
  return state?.stage === "questions"
    ? state.questions.find((q) => `answer:${q.id}` === field)?.question
    : undefined;
}

const shownIn = (state: Creation, field: Field) =>
  state.edits[field]?.value ?? savedIn(state.server, field);
/** What each field shows: what's typed here, or else what's saved. */
export const inputsIn = (state: Creation) =>
  (shownIn(state, "inputs") ?? NO_INPUTS) as CreationInputs;
export const promptIn = (state: Creation) =>
  (shownIn(state, "prompt") ?? "") as string;
export const answerIn = (state: Creation, id: string) =>
  (shownIn(state, `answer:${id}`) ?? NO_ANSWER) as Answer;

export const isAnswered = ({ options, text }: Answer) =>
  options.length > 0 || text.trim() !== "";
export const answerProblem = ({ text }: Answer) =>
  text.trim().length > LONGEST_ANSWER
    ? `An answer can have up to ${LONGEST_ANSWER.toLocaleString("en-IN")} characters.`
    : null;

/** An edit that was put aside, as text to read and copy. */
export const textOf = ({ value }: Aside) =>
  typeof value === "string"
    ? value
    : "description" in value
      ? value.description
      : value.skipped
        ? "(Skipped)"
        : [...value.options, value.text].filter(Boolean).join("\n");
/** Whether its field is on this step, so that it can be used after all. */
export const canUse = ({ server }: Creation, { field, label }: Aside) =>
  savedIn(server, field) !== undefined && labelOf(server, field) === label;

const editsIn = ({ edits }: Creation) =>
  Object.entries(edits) as [Field, Edit][];
/** The edits that save themselves. The description's form waits for Generate. */
const dirtyEdits = (state: Creation) =>
  editsIn(state).filter(([field, edit]) => edit.dirty && field !== "inputs");

/** Whether leaving the page would lose something. */
export const hasUnsaved = (state: Creation) =>
  state.aside.length > 0 ||
  dirtyEdits(state).length > 0 ||
  Boolean(
    state.edits.inputs?.dirty &&
    !same(
      clean(state.edits.inputs.value),
      savedIn(state.server, "inputs") ?? NO_INPUTS,
    ),
  );

/** What's wrong, if anything: with the last click, or else with the page. */
export const problemIn = ({ error, stopped }: Creation) => error ?? stopped;

export function saveStatus(state: Creation) {
  const unsaved = dirtyEdits(state).length > 0;
  if (state.saving) return "Saving…";
  if (unsaved && (state.stopped || state.abandoned)) return "Not saved";
  if (state.saveError)
    return state.saveError === state.error ? "Not saved" : state.saveError;
  return unsaved ? "Saving…" : "Saved";
}

/** Waiting for something that only a check of the saved state can bring. */
export const isWaiting = ({ sessionId, server }: Creation) =>
  sessionId !== null && (server === null || server.stage === "generating");

function showInUrl(sessionId: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("session", sessionId);
  // Next keeps its router in step with this, without loading the page again.
  window.history.replaceState(null, "", url.toString());
}

/** `state` is null if it still has to be loaded. `start` fills in the form of a new session. */
export function createCreation(
  sessionId: string | null,
  state: CreationState | null,
  start: CreationInputs = NO_INPUTS,
) {
  const store = createStore<Creation>()(() => ({
    sessionId,
    server: sessionId ? state : { stage: "not_found" },
    edits:
      !sessionId || state?.stage === "not_found"
        ? { inputs: { value: start, dirty: false } }
        : {},
    aside: [],
    acting: null,
    saving: false,
    abandoned: false,
    stopped: null,
    error: null,
    saveError: null,
  }));
  const { getState: get, setState: set } = store;

  let last: Promise<unknown> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let here = true; // the page is open, not left or hidden
  let stuck = false; // a request has taken too long and still hasn't ended
  let queued = false; // a save is waiting its turn, and will send the latest edits
  let unsure = false; // a request failed, so it may or may not have changed something
  let surprises = 0; // how often the saved state changed in a way no reply here explains
  const sent: Partial<Record<Field, Value[]>> = {}; // values that may have been saved, for telling them from another tab's
  const unknownInputs: Value[] = []; // sent to Generate, but the reply was lost

  function inTurn<T>(work: () => Promise<T>) {
    const turn = last.then(work);
    last = turn.catch(() => {});
    return turn;
  }

  const quiet = () =>
    !here || get().abandoned || stuck || get().stopped !== null;

  /**
   * Makes one request, waiting only so long for its reply. Next holds every later one back until it ends, so
   * until then nothing else is sent. Its late reply may be old, so what's saved is read instead.
   */
  async function call<T>(request: () => Promise<T>, limit: number): Promise<T> {
    let clock: ReturnType<typeof setTimeout> | undefined;
    try {
      const reply = request();
      const value = await Promise.race([
        reply,
        new Promise<never>((_, reject) => {
          clock = setTimeout(() => {
            stuck = true;
            set({ stopped: STUCK });
            reply.then(() => ended(), ended);
            reject(new Error(STUCK));
          }, limit);
        }),
      ]);
      if (get().stopped) set({ stopped: null });
      return value;
    } catch (error) {
      const stopped = needsRefresh(error);
      if (stopped) {
        set({ stopped });
        unsure = true; // it may be long before anything works again, so what's saved is read first
      }
      throw error;
    } finally {
      clearTimeout(clock);
    }
  }

  /** The stuck request has ended. */
  function ended(error?: unknown) {
    stuck = false;
    set({
      stopped: needsRefresh(error),
      error: get().error === STUCK ? null : get().error,
    });
    void catchUp();
  }

  /** Reads what's saved, then goes on with the edits that should still be saved. */
  const catchUp = () =>
    inTurn(async () => {
      if (!here || stuck || get().stopped) return;
      await refresh();
      const edits = dirtyEdits(get());
      if (get().abandoned) {
        const { server, aside } = get();
        const kept = { ...get().edits };
        for (const [field] of edits) delete kept[field];
        set({
          edits: kept,
          aside: [
            ...aside,
            ...edits.map(([f, { value }]) => toAside(server, f, value, LEFT)),
          ],
          abandoned: false,
          saveError: null,
        });
      } else if (edits.length > 0) saveSoon(unsure ? RETRY_MS : 0);
    });

  /** Reads what's saved, unless there's nothing to read or the owner has to act first. */
  async function refresh() {
    if (!get().sessionId || get().server?.stage === "created") return;
    if (!here || stuck || get().stopped) return;
    if (await reload()) {
      if (get().error === CANT_CHECK) set({ error: null });
    } else if (isWaiting(get()) && !get().stopped) set({ error: CANT_CHECK });
  }

  /** The saved state, or undefined if it can't be read. */
  async function read() {
    try {
      const id = get().sessionId!;
      const state = await call(() => creationStateAction(id), REPLY_MS);
      unsure = false;
      return state;
    } catch {
      return undefined;
    }
  }

  async function reload() {
    const state = await read();
    if (state && adopt(state)) surprises++;
    return Boolean(state);
  }

  /** Takes in a saved state, and returns whether it's news. Nothing typed here is lost: see `aside`. */
  function adopt(next: CreationState) {
    const { server, aside } = get();
    if (server?.stage === "created") return false;
    if (server && "revision" in server && "revision" in next) {
      if (next.revision < server.revision) return false;
      if (next.revision === server.revision && next.stage === server.stage)
        return false;
    } else if (server?.stage === next.stage) return false;

    const otherQuestions =
      server?.stage === "questions" &&
      next.stage === "questions" &&
      !same(server.questions, next.questions);
    const kept: Creation["edits"] = {};
    const lost: Aside[] = [];
    const lose = (field: Field, value: Value, why: string) =>
      lost.push(toAside(server, field, value, why));
    for (const [field, edit] of editsIn(get())) {
      const mine = clean(edit.value);
      if (field === "inputs" && next.stage === "generating") {
        if (edit.dirty && !same(next.inputs, mine))
          lose(field, edit.value, NOT_USED);
        continue; // the run's own are used
      }
      const theirs =
        otherQuestions && field.startsWith("answer:")
          ? undefined
          : savedIn(next, field);
      const wasSent = (value: Value) =>
        sent[field]?.some((s) => same(s, value));
      if (theirs !== undefined && same(theirs, mine))
        kept[field] = { ...edit, dirty: false };
      else if (!edit.dirty)
        continue; // the saved one shows instead
      else if (theirs !== undefined) {
        if (same(theirs, savedIn(server, field)) || wasSent(theirs))
          kept[field] = edit;
        else lose(field, edit.value, CHANGED);
      } else if (field !== "inputs") lose(field, edit.value, CHANGED);
      else
        // A later step doesn't say which inputs it came from.
        lose(
          field,
          edit.value,
          unknownInputs.some((i) => same(i, mine)) ? MAYBE_USED : NOT_USED,
        );
    }
    // What was put aside may turn out to be what's saved.
    const open = aside.filter(
      ({ field, label, value }) =>
        labelOf(next, field) !== label ||
        !same(savedIn(next, field), clean(value)),
    );
    set({ server: next, edits: kept, aside: [...open, ...lost] });
    if (dirtyEdits(get()).length === 0) set({ saveError: null });
    return true;
  }

  const toAside = (
    server: CreationState | null,
    field: Field,
    value: Value,
    why: string,
  ): Aside => ({
    field,
    label: labelOf(server, field) ?? "Your text",
    value,
    why,
  });

  /**
   * Sends one change and takes in the reply. Returns why it wasn't made, or null. After a failed request,
   * `done` says whether the saved state shows it was made anyway, and `lost` is told that its reply was lost.
   * `replaces` is the edit that the change takes the place of, if the reply confirms it.
   */
  async function send(
    request: (seen: {
      sessionId: string;
      revision: number;
    }) => Promise<CreationReply>,
    done: (state: CreationState) => boolean,
    {
      limit = REPLY_MS,
      replaces,
      lost,
    }: {
      limit?: number;
      replaces?: (state: CreationState | undefined) => Field | null;
      lost?: () => void;
    } = {},
  ): Promise<string | null> {
    if (!here || get().abandoned) return LEFT_FIRST;
    const revision = revisionOf(get().server);
    let state: CreationState | undefined;
    let error: string | null;
    try {
      const sessionId = get().sessionId!;
      const reply = await call(() => request({ sessionId, revision }), limit);
      state = reply.state;
      error = reply.outdated ? NEWER : (reply.error ?? null);
    } catch {
      unsure = true;
      lost?.();
      if (!quiet()) state = await read();
      if (!state) return get().stopped ?? OFFLINE;
      error =
        revisionOf(state) === revision ? OFFLINE : done(state) ? null : NEWER;
    }
    const replaced = error ? null : replaces?.(state);
    if (replaced) {
      const edits = { ...get().edits };
      delete edits[replaced];
      set({ edits });
    }
    if (state && adopt(state) && error) surprises++;
    return error;
  }

  /** Saves every edit made so far, in one request. Returns why it couldn't, or null. Call it in turn. */
  async function saveEdits(): Promise<string | null> {
    const { server } = get();
    const edits = dirtyEdits(get());
    if (edits.length === 0) {
      set({ saveError: null });
      return null;
    }
    let error: string | null | undefined = edits
      .map(([, { value }]) =>
        typeof value === "string"
          ? promptProblem(value)
          : answerProblem(value as Answer),
      )
      .find((problem) => problem !== null);
    if (!error) {
      const values = edits.map(
        ([field, { value }]) => [field, clean(value)] as const,
      );
      for (const [field, value] of values) (sent[field] ??= []).push(value);
      set({ saving: true });
      error = await send(
        (seen) =>
          server?.stage === "review"
            ? savePromptAction({ ...seen, prompt: values[0]![1] as string })
            : saveProgressAction({
                ...seen,
                position: positionOf(server),
                answers: Object.fromEntries(
                  values.map(([field, value]) => [
                    field.slice("answer:".length),
                    value as Answer,
                  ]),
                ),
              }),
        (state) =>
          values.every(([field, value]) => same(savedIn(state, field), value)),
      );
      set({ saving: false });
      // Until it's known whether these were saved, they're needed to recognise them.
      if (error !== OFFLINE && !unsure)
        for (const [field] of values) delete sent[field];
    }
    const left = dirtyEdits(get()).length > 0;
    const again = left && (error === OFFLINE || error === NEWER);
    if (again) saveSoon(RETRY_MS);
    set({ saveError: !left ? null : again ? NOT_YET : (error ?? null) });
    if (error === NEWER || (error && !left)) set({ error });
    return error ?? null;
  }

  function saveSoon(ms: number) {
    clearTimeout(timer);
    if (!quiet()) timer = setTimeout(saveNow, ms);
  }

  function saveNow() {
    clearTimeout(timer);
    if (queued || quiet()) return;
    queued = true;
    void inTurn(async () => {
      queued = false;
      if (quiet()) return;
      const known = !unsure || (await reload());
      if (quiet()) return; // it may have been left while that was read
      if (known) return saveEdits();
      if (dirtyEdits(get()).length === 0) return;
      set({ saveError: NOT_YET });
      saveSoon(RETRY_MS);
    });
  }

  /** Changes a field. Typing is saved after a short pause, and a choice right away. */
  function edit(field: Field, value: Value, now = false) {
    if (get().acting) return; // the fields are disabled meanwhile
    set({
      edits: { ...get().edits, [field]: { value, dirty: true } },
      abandoned: false, // still here, and changing it
      error: null,
    });
    if (field === "inputs") return;
    if (now) saveNow();
    else saveSoon(PAUSE_MS);
  }

  /**
   * Handles one click at a time. If something unexpected was saved meanwhile, it stops to let the owner look,
   * and says so unless that's what the click was for (`done`). A click also tries again after `stopped`, unless
   * a request is stuck: anything sent would only wait behind it.
   */
  async function act(
    action: Action,
    work: () => Promise<string | null>,
    done: (state: CreationState) => boolean,
  ) {
    if (get().acting) return;
    if (stuck) return set({ error: STUCK });
    const { stopped } = get();
    set({ acting: action, abandoned: false, error: null });
    const before = surprises;
    let error = await inTurn(async () => {
      if (stuck) return STUCK;
      if (!here || get().abandoned) return LEFT_FIRST;
      if (unsure && !(await reload())) return get().stopped ?? OFFLINE;
      if (surprises === before) return work();
      const { server } = get();
      return server && done(server) ? null : (get().error ?? NEWER);
    });
    const { server } = get();
    if (action === "create" && error === NEWER && server?.stage === "review")
      error = CHECK_AGAIN;
    set({ acting: null, error });
    if (stopped && dirtyEdits(get()).length > 0) saveSoon(PAUSE_MS); // if it can be saved again now
  }

  /** `skipped` is the question being skipped. Its typed answer goes only once something can be sent. */
  const move = (action: Action, by: 1 | -1, skipped?: Field) => {
    const position = positionOf(get().server) + by;
    const done = (state: CreationState) => positionOf(state) === position;
    return act(
      action,
      async () => {
        const { edits } = get();
        if (skipped)
          set({
            edits: { ...edits, [skipped]: { value: SKIPPED, dirty: true } },
          });
        return (
          (await saveEdits()) ??
          send((seen) => saveProgressAction({ ...seen, position }), done)
        );
      },
      done,
    );
  };

  /** The question on screen. */
  const question = () => {
    const { server } = get();
    return server?.stage === "questions"
      ? server.questions[server.position - 1]
      : undefined;
  };

  return {
    ...store,
    edit,

    /** Generate Agent and Try again. The session's id goes in the URL first, so a refresh finds the run. */
    async generate() {
      if (get().acting) return;
      if (!get().sessionId) {
        const id = crypto.randomUUID();
        set({ sessionId: id });
        showInUrl(id);
      }
      const inputs = inputsIn(get());
      const used = (state: CreationState) =>
        "inputs" in state && same(state.inputs, clean(inputs));
      await act(
        "generate",
        async () => {
          // An edit until it's known that a run used it: this request may join one that uses others.
          const { edits } = get();
          set({ edits: { ...edits, inputs: { value: inputs, dirty: true } } });
          return send(
            (seen) => generateAgentAction({ ...seen, ...inputs }),
            used,
            {
              limit: START_MS,
              // Past generating, it only returns a result that came from these.
              replaces: (state) =>
                state && state.stage !== "generating" ? "inputs" : null,
              lost: () => unknownInputs.push(clean(inputs)),
            },
          );
        },
        used,
      );
    },

    async next() {
      const asked = question();
      if (asked && isAnswered(answerIn(get(), asked.id))) await move("next", 1);
    },

    /** Goes on without an answer, taking back any given here. */
    async skip() {
      const asked = question();
      if (asked) await move("skip", 1, `answer:${asked.id}`);
    },

    /** Previous, and the way back from the review. */
    back: () => move("back", -1),

    /** Puts the AI's version back, in place of any edit, saved or not. Returns why it couldn't, or null. */
    async restore() {
      const done = (state: CreationState) =>
        state.stage === "review" && !state.edited;
      const restoring = async () => {
        const { server } = get();
        if (
          server?.stage !== "review" ||
          (!server.edited && promptIn(get()) === server.aiPrompt)
        )
          return null; // it's back already: the second click of two
        return send(
          (seen) => savePromptAction({ ...seen, prompt: null }),
          done,
          { replaces: () => "prompt" },
        );
      };
      await act("restore", restoring, done);
      return problemIn(get());
    },

    create() {
      const done = (state: CreationState) => state.stage === "created";
      return act(
        "create",
        async () => {
          if (get().aside.length > 0) return DECIDE_FIRST;
          return (
            promptProblem(promptIn(get())) ??
            (await saveEdits()) ??
            (await send(createAgentAction, done, { limit: START_MS }))
          );
        },
        done,
      );
    },

    /** Uses something that was put aside, in place of what's saved. */
    use(item: Aside) {
      if (get().acting || !canUse(get(), item)) return;
      set({ aside: get().aside.filter((a) => a !== item) });
      edit(item.field, item.value, true);
    },
    discard: (item: Aside) =>
      set({ aside: get().aside.filter((a) => a !== item), error: null }),

    /** The page is open, for the first time or again. Returns what to do when it's left or hidden. */
    open() {
      here = true;
      void catchUp();
      return () => {
        here = false;
        clearTimeout(timer);
      };
    },

    /** The owner chose to leave without saving: these edits are only saved if they come back and say so. */
    abandon() {
      clearTimeout(timer);
      if (dirtyEdits(get()).length > 0) set({ abandoned: true });
    },

    /** Reads the saved state. Never starts anything. */
    check: () => inTurn(refresh),

    /** Checks every few seconds, one check at a time, until there's a result. Returns how to stop. */
    watch() {
      let on = true;
      let wait: ReturnType<typeof setTimeout>;
      const again = () => {
        wait = setTimeout(async () => {
          await this.check();
          if (on && isWaiting(get())) again();
        }, CHECK_MS);
      };
      again();
      return () => {
        on = false;
        clearTimeout(wait);
      };
    },
  };
}

export type CreationStore = ReturnType<typeof createCreation>;
