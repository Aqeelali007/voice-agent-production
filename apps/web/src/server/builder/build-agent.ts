import {
  AgentSpec,
  type Language,
  validateWorkflow,
  type WorkflowIssue,
} from "@voice/agent-config";

import { LONGEST_PROMPT } from "@/lib/creation";
import { fixFlow, removeSteps } from "@/server/builder/fix-flow";
import {
  type Answers,
  type Draft,
  type GeneratedAgent,
  LONGEST_OPTION,
  MOST_OPTIONS,
  toAgentSpec,
  toId,
} from "@/server/builder/schemas";

// Turns a new agent's one generated response and the owner's answers into the agent: plain code with no
// model call, so the same response and answers always give the same agent.

const MOST_QUESTIONS = 5;
export { LONGEST_PROMPT };

// Voice, language and AI settings have their own places, so those questions are dropped. The patterns are
// narrow on purpose: losing a question about the business (its staff, products, courses, documents or
// services) is worse than keeping one about a setting, so an unclear question stays. A language question
// goes only when it's clearly the agent, its callers or its calls that use the language.
const oneOf = (words: string) => `(?:${words.replaceAll(" ", "|")})`;
const some = (words: string) => `(?:${oneOf(words)}[\\s,]+)*`; // any number of these words, or none
const SPOKEN =
  "(?:telugu|hindi|english|tamil|kannada|malayalam|marathi|bengali|gujarati|urdu|telglish|hinglish)";
const NAMED = `${SPOKEN}(?:[\\s,/&]+${some("and or in only both")}${SPOKEN})*\\b`; // "Telugu or only Hindi"
const THE = some("the your our its a an new most all any of ai voice phone");
// "It" and "we" are the agent only after a word like "should": elsewhere they can be a product or the staff.
const AGENT =
  "(?:\\b(?:agent|assistant|bot|ai)|(?<=\\b(?:should|shall|will|would|must|can|could|want|like|prefer|need)\\s+)(?:it|we))";
const CUSTOMER = oneOf("customers? clients? patients?");
// Not "the doctors on call"
const WHO = `(?:${AGENT}|\\b(?:callers?|${CUSTOMER}|(?<!\\bon\\s)(?:call|conversation|greeting)s?))`;
const THEN = some(
  "to should will can be able also only always first mainly mostly usually often",
);
const SAY = oneOf(
  "speak talk use understand support prefer answer answered reply respond greet taken handled be",
);
const DONE = "(?=\\s*(?:[?.,]|$))";
/** "... on calls", "... to your customers", "... when a customer calls" */
const ON_CALLS = `${some("for on in during with to when while if at from start beginning of answer answering greet greeting the your our its a an each every all new phone")}(?:calls|callers?|call${DONE}|the phone|they call|${CUSTOMER}(?=\\s*(?:[?.,]|$|calls?\\b)))`;
/** Where a phrase stops, so what follows can't make it about something else, like "Telugu textbooks". */
const END = `(?=\\s*(?:\\b(?:in|be|first|only|too|as well|both|or both|most|mostly|mainly)\\b\\s*)*(?:[?.,]|$|\\b${ON_CALLS}))`;
/** As END, after "voice" or "accent", but not "voice lessons" */
const ALONE =
  "s?(?=\\s*(?:[?.,]|$|(?:should|would|do|does|will|is|works?|suits?|fits?|sounds?|type|style|gender|better)\\b))";
const GENDER =
  "(?:female|male|feminine|masculine|wom[ae]n|m[ae]n|lady|gentleman)\\b(?:['’]s)?";
const BOT = `${THE}(?:agent|assistant|bot)\\b`;
const LIKE = some("like more as either both a an young older");
const GENDERS = `${LIKE}${GENDER}(?:(?:\\s+${BOT})?[\\s,/]+${some("or and than")}${LIKE}${GENDER})*`;
const SETTINGS = [
  "\\b(?:tts|stt|text[- ]to[- ]speech|speech[- ]to[- ]text|speech recognition|(?:ai|llm|gpt|gemini|language) models?)\\b",
  // Voice and accent
  `\\b(?:which|what|(?:kind|type|sort) of|preferred)\\s+(?:[\\w-]+\\s+){0,2}?(?:voice|accent)${ALONE}`,
  `${WHO}\\s+(?:to\\s+)?(?:have|use|speak|talk|sound)\\b[^?]*\\b(?:voice|accent)${ALONE}`,
  // The voice's gender: of the voice or the agent, or of who the caller hears
  `\\b${GENDER}(?:[-\\s]sounding\\b|\\s+voice(?!s)(?:${ALONE}|${END}))`,
  `(?:(?:${AGENT}|\\bvoice)\\s+${THEN}(?:(?:sound|speak|talk|come\\s+across)\\s+)?|\\b(?:hear|(?:answered|greeted)\\s+by)\\s+)${GENDERS}(?:\\s+${BOT})?${END}`,
  `(?:^|\\b(?:(?:you|we|callers)\\s+(?:want|like|prefer|need|use)|should)\\s+)${GENDERS}\\s+${BOT}${END}`,
  `\\bgender\\s+${some("preference of for should would do you want like prefer")}${THE}(?:${AGENT}|voice)(?:${DONE}|\\s+${THEN}(?:be|have|sound)\\b)`,
  `\\b(?:agent|assistant|bot|voice)(?:['’]s)?\\s+(?:voice\\s+)?gender\\b`,
  // A language, named or not, with who uses it or what it's for
  `\\blanguages?\\s+${some("that do does should shall will would must can could you want like prefer need")}${THE}${WHO}\\s+${THEN}${SAY}${END}`,
  `\\b(?:languages?\\s+${some("should do would you want like prefer to be use used is are best spoken")}|(?:you|we)\\s+(?:want|like|prefer|use)\\s+${NAMED}\\s+)(?:for|on|during|with|by)\\s+${ON_CALLS}`,
  `\\blanguages?\\s+(?:do|would|should)\\s+(?:you|we)\\s+(?:(?:want|need|like)\\s+to\\s+)?(?:offer\\s+)?(?:support|prefer)${END}`,
  `\\b(?:your|the|a|(?:agent|caller|${CUSTOMER})s?['’]s?)\\s+(?:preferred|main|primary|default)\\s+languages?${END}`,
  `${WHO}\\s+${THEN}${SAY}\\s+(?:${some("to with the your all")}(?:calls|callers?|${CUSTOMER}|questions)\\s+)?${some("in both only mainly")}${NAMED}${END}`,
  `(?:${AGENT}|\\bcallers?)\\s+${THEN}(?:switch|change|choose)\\s+${some("between to from the a")}(?:languages?|${NAMED})${END}`,
].map((pattern) => new RegExp(pattern, "i"));
const BUSINESS =
  /\b(?:you|your \w+)\s+(?:(?:also|currently)\s+)?(?:sell|teach|offer|provide|stock|repair|train|build|make|cover)\b(?! support)|\b(?:courses?|class(?:es)?|lessons?|books?|exams?|tuition|programming|translat\w+|interpret\w+)\b/i;
const isSetting = (question: string) =>
  !BUSINESS.test(question) && SETTINGS.some((s) => s.test(question));

/** The questions to ask, cleaned up, then those over the limit, which count as skipped. */
function cleanQuestions(response: GeneratedAgent) {
  const ids = new Set<string>();
  const questions = response.questions
    .filter((q) => q.question && !isSetting(q.question))
    .map((q) => {
      const base = toId(q.id);
      let id = base;
      for (let n = 2; ids.has(id); n++) id = `${base}_${n}`;
      ids.add(id);
      const labels = new Set<string>();
      const options = q.options
        .filter(({ label }) => {
          const same = label.toLowerCase();
          if (!label || label.length > LONGEST_OPTION || labels.has(same))
            return false;
          return labels.add(same);
        })
        .slice(0, MOST_OPTIONS);
      const detail =
        q.detail.replace(/[\s.?!]+$/, "") || `the answer to "${q.question}"`;
      return { ...q, id, options, detail };
    });
  return {
    asked: questions.slice(0, MOST_QUESTIONS),
    dropped: questions.slice(MOST_QUESTIONS),
  };
}

/**
 * The questions as the browser may see them: an answer names an option by its label. Their rules, what
 * they turn off, the flow and the prompt stay on the server.
 */
export const questionsFor = (response: GeneratedAgent) =>
  cleanQuestions(response).asked.map(
    ({ id, topic, question, multiple, options }) => ({
      id,
      topic,
      question,
      multiple,
      options: options.map((o) => o.label),
    }),
  );
export type CreationQuestion = ReturnType<typeof questionsFor>[number];

/** What the answers add to the prompt, what's still unanswered, and the steps they turn off. */
function applyAnswers(response: GeneratedAgent, answers: Answers) {
  const { asked, dropped } = cleanQuestions(response);
  const rules: string[] = [];
  const details: string[] = [];
  const unanswered: string[] = [];
  const off: string[] = [];
  for (const q of [...asked, ...dropped]) {
    // hasOwn: an id can be the name of something every object has, like "constructor"
    const answer =
      asked.includes(q) && Object.hasOwn(answers, q.id)
        ? answers[q.id]
        : undefined;
    const given = answer && !answer.skipped ? answer : undefined;
    const typed = given?.text.trim() ?? "";
    const matching = q.options.filter((o) => given?.options.includes(o.label));
    const chosen = q.multiple ? matching : matching.slice(0, 1);
    if (!typed && chosen.length === 0) {
      unanswered.push(q.detail);
      rules.push(
        `The business hasn't confirmed ${q.detail}. Don't state or guess it; say you'll check.`,
      );
      off.push(...q.skip_turns_off);
      continue;
    }
    rules.push(...chosen.map((o) => o.rule || `${q.question} ${o.label}`));
    if (typed) details.push(`${q.question} ${typed}`);
    // Typed text can mean anything, so with it nothing is turned off.
    else {
      const [first, ...others] = chosen.map((o) => o.turns_off.map(toId));
      off.push(...first!.filter((id) => others.every((o) => o.includes(id))));
    }
  }
  return {
    rules,
    details,
    unanswered: [...new Set(unanswered)],
    off: new Set(off.map(toId)),
  };
}

/** The owner's choice of language, or else the model's. */
function languagesFor(
  { language, other_languages }: GeneratedAgent,
  chosen: Language | null,
): AgentSpec["languages"] {
  const primary = chosen ?? language;
  const secondary = [...new Set(other_languages)].filter((l) => l !== primary);
  return {
    primary,
    secondary,
    auto_detect: secondary.length > 0,
    allow_switching: secondary.length > 0,
    keep_english_terms: true,
  };
}

/** The first of each id or name, as it will be in the spec; blank ones are dropped. */
function named<T>(all: T[], name: (item: T) => string) {
  const seen = new Set<string>();
  return all.filter((item) => {
    const id = name(item) && toId(name(item));
    return id && !seen.has(id) && seen.add(id);
  });
}

const purposeOf = ({ agent, role }: GeneratedAgent) =>
  agent.purpose || agent.description || role;
const stepId = (s: GeneratedAgent["steps"][number]) =>
  toId(s.id || s.name || s.type);
/** A number within the spec's limits; 0 means not set. */
const within = (value: number, most: number) =>
  value > 0 ? Math.min(Math.max(Math.round(value), 1), most) : null;

/** The whole response as a draft agent: every path, before any answer. */
function toDraft(
  response: GeneratedAgent,
  languages: AgentSpec["languages"],
): Draft {
  const params = (all: GeneratedAgent["outcome_fields"]) =>
    named(all, (p) => p.name).map((p) => ({
      ...p,
      description: p.description || p.name,
    }));
  const tools = named(response.tools, (t) => t.id || t.name).map((t) => ({
    id: toId(t.id || t.name),
    name: t.name || t.id,
    description: t.description || t.name || t.id,
    role: t.role,
    parameters: params(t.parameters),
  }));
  const recorded = new Set(
    tools.filter((t) => t.role === "record").map((t) => t.id),
  );
  // Business-side logging runs after the call (post_call_actions), never as a step in the call.
  const all = named(response.steps, stepId);
  const dropped = new Map(
    all
      .filter((s) => s.tool && recorded.has(toId(s.tool)))
      .map((s) => [stepId(s), s]),
  );
  const around = (to: string) => {
    for (let hops = 0; dropped.has(to) && hops < dropped.size; hops++)
      to = dropped.get(to)!.exits.find((e) => e.kind === "next")?.to ?? "";
    return dropped.has(to) ? "" : to;
  };
  const steps = all
    .filter((s) => !dropped.has(stepId(s)))
    .map((s) => ({
      ...s,
      exits: s.exits
        .map((e) => ({ ...e, to: around(e.to) }))
        .filter((e) => e.to),
    }));
  const purpose = purposeOf(response);
  const { name, type, description } = response.agent;
  const { tone, style, formality } = response.personality;
  return {
    agent: {
      name: name.slice(0, 80).trim() || "New agent",
      type,
      description: description || purpose,
      purpose,
    },
    personality: {
      tone: tone || "warm",
      style: style || "short, simple sentences",
      formality,
    },
    languages,
    objectives: [],
    nodes: steps.map((s) => ({
      ...s,
      id: stepId(s),
      name: s.name || s.id || s.type,
      fields: named(s.fields, (f) => f.name).map((f) => ({
        ...f,
        description: f.description || f.name,
      })),
      timeout_secs: within(s.timeout_secs, 600),
      max_retries: within(s.max_retries, 5),
    })),
    edges: steps.flatMap((s) =>
      s.exits.map((exit, i) => ({
        id: `${stepId(s).slice(0, 50)}_exit_${i + 1}`,
        source: stepId(s),
        target: exit.to,
        kind: exit.kind,
        condition: exit.condition,
      })),
    ),
    tools,
    guardrails: [],
    escalation_rules: [],
    post_call_actions: [
      ...response.post_call_actions.flatMap((a) => {
        const tool = tools.find((t) => t.id === toId(a.tool))?.id ?? null;
        const description =
          a.description ||
          (a.type === "summary" ? "Save a short summary of the call." : "");
        // The owner can't edit these, so one that couldn't run isn't kept.
        return description && (tool || a.type !== "tool")
          ? [{ type: a.type, description, tool }]
          : [];
      }),
      ...tools
        .filter(
          (t) =>
            t.role === "record" &&
            !response.post_call_actions.some((a) => toId(a.tool) === t.id),
        )
        .map((t) => ({
          type: "tool" as const,
          description: t.description,
          tool: t.id,
        })),
    ],
    outcome_fields: params(response.outcome_fields),
  };
}

/** Whether the response can become a valid agent. If it can, it can with any answers. */
export const isUsable = (response: GeneratedAgent) =>
  AgentSpec.safeParse(
    toAgentSpec(toDraft(response, languagesFor(response, null)), {
      provider: "sarvam",
      voice_id: "checked later",
      speed: 1,
    }),
  ).success;

/** A field or parameter that holds the caller's own number. */
const CALLER_PHONE =
  /^(?:(?:caller|customer|contact|mobile)_)?(?:phone|mobile)(?:_?(?:number|no))?$/;

/**
 * The call already identifies the caller, so a step that only asks for their number is turned off, and a
 * mixed one loses the field, unless a tool takes a phone value (the model then has to ask for it).
 * Edits `spec` in place; `off` gets the steps left with nothing to ask.
 */
function dropPhoneAsks(spec: AgentSpec, off: Set<string>) {
  const isPhone = (name: string) => CALLER_PHONE.test(name);
  const names = (schema: object) =>
    Object.keys((schema as { properties?: object }).properties ?? {});
  if (spec.tools.some((t) => names(t.input_schema).some(isPhone))) return;
  for (const node of spec.workflow.nodes) {
    const kept = node.fields?.filter((f) => !isPhone(f.name));
    if (!node.fields?.length || kept?.length === node.fields.length) continue;
    if (kept?.length) node.fields = kept;
    else off.add(node.id);
  }
  const outcome = spec.outcome_schema as {
    properties?: Record<string, unknown>;
    required?: string[];
  };
  for (const name of names(outcome))
    if (isPhone(name)) delete outcome.properties![name];
  if (outcome.required)
    outcome.required = outcome.required.filter((n) => !isPhone(n));
}

/**
 * Confirmation steps the open-mode runtime ignores (it holds writes for the caller's yes itself), that can go
 * without breaking a link: only next links lead in, and a next link leads on.
 */
function ignoredConfirmations({ nodes, edges }: AgentSpec["workflow"]) {
  return new Set(
    nodes
      .filter(
        (n) =>
          n.type === "confirmation" &&
          edges.some((e) => e.source === n.id && e.kind === "next") &&
          edges.every((e) => e.target !== n.id || e.kind === "next"),
      )
      .map((n) => n.id),
  );
}

/**
 * The spec with what a flexible conversation doesn't want taken out: steps that only ask for the caller's
 * number (the call identifies them), that field in mixed steps, and confirmation steps. A copy.
 */
export function makeFlexible(spec: AgentSpec): AgentSpec {
  const next = structuredClone(spec);
  const off = new Set<string>();
  dropPhoneAsks(next, off);
  for (const id of ignoredConfirmations(next.workflow)) off.add(id);
  for (const n of next.workflow.nodes)
    if (["call_start", "greeting", "call_ending"].includes(n.type))
      off.delete(n.id);
  const toolIds = next.tools.map((t) => t.id);
  next.workflow = fixFlow(removeSteps(next.workflow, off), toolIds);
  return next;
}

const LONGEST_CLOSING = 160;

/** Closing lines the agent says right before hanging up that ask something or run long. */
export function closingFlags({ workflow }: AgentSpec): WorkflowIssue[] {
  return workflow.nodes
    .filter((n) => n.type === "call_ending" && n.say)
    .flatMap((n) => {
      const say = n.say!;
      const why = say.includes("?")
        ? "asks a question"
        : say.length > LONGEST_CLOSING
          ? "is long"
          : "";
      return why
        ? [
            {
              code: "closing_line",
              node: n.id,
              message: `Your closing line "${n.name}" ${why}; the agent says it right before hanging up. Shorten it to a simple goodbye.`,
            },
          ]
        : [];
    });
}

/** Tools that write for the caller: a booking, a change or cancellation, a lead or CRM record. */
const WRITE_TOOL = /book|resched|cancel|lead|crm/i;

/** Flags a write step that a step other than a confirmation leads into, so nothing is done unasked. */
export function unconfirmedWrites({ workflow, conversation }: AgentSpec) {
  // An open-mode agent's code holds every write until the caller says yes, so it needs no such step.
  if (conversation?.mode === "open") return [];
  const { nodes, edges } = workflow;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return nodes
    .filter(
      (n) => n.type === "tool_execution" && n.tool && WRITE_TOOL.test(n.tool),
    )
    .filter((n) =>
      edges.some(
        (e) =>
          e.target === n.id &&
          e.kind === "next" &&
          byId.get(e.source)?.type !== "confirmation",
      ),
    )
    .map((n) => ({
      code: "write_without_confirmation",
      message: `"${n.name}" makes a change for the caller, but a step other than a confirmation leads into it. Add a confirmation step before it.`,
      node: n.id,
    }));
}

/**
 * The agent for a usable response and the owner's answers. `prompt` is the AI's version, kept out of the
 * spec because the owner may edit it. `unanswered` lists what the business hasn't confirmed. `problems` is
 * what the owner still has to fix: in the flow, or a prompt that's too long (code "prompt_too_long").
 */
export function buildAgent(
  response: GeneratedAgent,
  input: {
    answers: Answers;
    language: Language | null; // the owner's choice, or null for "not sure yet"
    voiceFor: (language: Language) => AgentSpec["voice"];
    documentIds: string[];
  },
): {
  spec: AgentSpec;
  prompt: string;
  unanswered: string[];
  problems: WorkflowIssue[];
} {
  const { rules, details, unanswered, off } = applyAnswers(
    response,
    input.answers,
  );
  const languages = languagesFor(response, input.language);
  const full = AgentSpec.parse(
    toAgentSpec(
      toDraft(response, languages),
      input.voiceFor(languages.primary),
      input.documentIds,
    ),
  );

  dropPhoneAsks(full, off);
  for (const id of ignoredConfirmations(full.workflow)) off.add(id);

  // Fixed first, so that turned-off steps are followed along sound links.
  const toolIds = full.tools.map((t) => t.id);
  const all = fixFlow(full.workflow, toolIds);
  const greeting = all.nodes.find((n) => n.type === "greeting");
  if (greeting) off.delete(greeting.id);
  const endings = all.nodes.filter((n) => n.type === "call_ending");
  if (endings.every((n) => off.has(n.id))) off.delete(endings.at(-1)!.id);
  const workflow = fixFlow(removeSteps(all, off), toolIds);

  // Left out: what depends on a removed step, and the tools no step uses any more. A tool that only
  // post-call actions ever ran stays with them.
  const left = new Set(workflow.nodes.map((n) => n.id));
  const removed = new Set(
    response.steps.map(stepId).filter((s) => !left.has(s)),
  );
  const texts = (items: GeneratedAgent["goals"]) =>
    items
      .filter((i) => i.text && !(i.step && removed.has(toId(i.step))))
      .map((i) => i.text);
  const uses = (nodes: AgentSpec["workflow"]["nodes"], tool: string) =>
    nodes.some((n) => n.tool === tool);
  const tools = full.tools.filter(
    ({ id }) =>
      uses(workflow.nodes, id) ||
      (!uses(full.workflow.nodes, id) &&
        full.post_call_actions.some((a) => a.tool === id)),
  );
  const goals = texts(response.goals);
  const spec: AgentSpec = {
    ...full,
    conversation: { mode: "open", end_uninterested: false },
    objectives: goals,
    workflow,
    tools,
    post_call_actions: full.post_call_actions.filter(
      (a) => !a.tool || tools.some((t) => t.id === a.tool),
    ),
  };

  const bullets = (lines: string[]) =>
    [...new Set(lines)].map((line) => `- ${line}`).join("\n");
  const sections = [
    ["Role", response.role || purposeOf(response)],
    ["Goals", bullets(goals)],
    ["Responsibilities", bullets(texts(response.responsibilities))],
    ["Tone", response.tone_notes],
    [
      "Business details",
      bullets([...texts(response.business_details), ...details]),
    ],
    ["Customer scenarios", bullets(texts(response.scenarios))],
    ["Business rules", bullets([...texts(response.business_rules), ...rules])],
    ["When to hand over", bullets(texts(response.handover))],
  ];
  const prompt = sections
    .filter(([, body]) => body)
    .map(([heading, body]) => `## ${heading}\n${body}`)
    .join("\n\n");

  const problems = [
    ...validateWorkflow({ ...spec, prompt }),
    ...unconfirmedWrites(spec),
    ...closingFlags(spec),
  ];
  if (prompt.length > LONGEST_PROMPT)
    problems.push({
      code: "prompt_too_long",
      message: `The prompt is ${prompt.length.toLocaleString("en-IN")} characters long. Shorten it to ${LONGEST_PROMPT.toLocaleString("en-IN")} or fewer.`,
    });
  return { spec, prompt, unanswered, problems };
}
