import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import {
  AgentOverviewPresentation,
  type AgentOverviewPresentationProps,
} from "./overview-presentation";

const baseProps: AgentOverviewPresentationProps = {
  agent: {
    id: "agent-1",
    name: "Front desk",
    status: "OFFLINE",
    statusReason: null,
    createdAt: new Date("2026-11-20T10:00:00Z"),
  },
  role: "Receptionist",
  voice: "Maya",
  languages: ["English", "Hindi"],
  inUseVersion: 3,
  isLive: false,
  blockedReason: undefined,
  purpose: "Answer incoming questions and route each caller.",
  objectives: ["Identify the caller", "Resolve the request"],
  workflowSteps: 6,
  workflowProblems: 2,
  actionCount: 1,
  readiness: [
    {
      label: "Choose a voice",
      done: true,
      href: "/agents/agent-1/voice",
      action: "Open Voice",
    },
    {
      label: "Approve a version",
      done: false,
      href: "/agents/agent-1/review",
      action: "Review",
    },
  ],
  statusControls: <button>Go online…</button>,
  healthControl: null,
};

function render(props: Partial<AgentOverviewPresentationProps> = {}) {
  return renderToStaticMarkup(
    <AgentOverviewPresentation {...baseProps} {...props} />,
  );
}

describe("agent overview presentation", () => {
  test("says when calls follow the prompt instead of the purpose and objectives", () => {
    expect(render()).not.toContain("follows its prompt");
    expect(render({ followsPrompt: true })).toContain(
      "On calls it follows its prompt, which is in Training.",
    );
  });

  test("keeps readiness progress, operational facts, and every route link", () => {
    const html = render();

    expect(html).toContain("1 of 2 ready");
    expect(html).toContain("Operational status");
    expect(html).toContain("Version 3 is in use");
    expect(html).toContain("Receptionist");
    expect(html).toContain("English, Hindi");
    expect(html).toContain("Maya");
    expect(html).toContain("20 Nov 2026");
    expect(html).toContain("agent-1");
    expect(html).toContain("Answer incoming questions and route each caller.");
    expect(html).toContain("6 steps in its call script");
    expect(html).toContain("2 to fix");
    expect(html).toContain("1 action");

    for (const href of [
      "/agents/agent-1/voice",
      "/agents/agent-1/review",
      "/agents/agent-1/flow",
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
  });

  test("counts only required rows and shows what's wrong on rows without a link", () => {
    const html = render({
      readiness: [
        ...baseProps.readiness,
        {
          label: "Add knowledge (optional)",
          done: false,
          optional: true,
          detail: "Upload documents it can answer from.",
          href: "/agents/agent-1/training",
          action: "Open Training",
        },
        {
          label: "Voice runtime set up",
          done: false,
          detail: "Talking to agents needs RUNTIME_SECRET.",
        },
      ],
    });

    expect(html).toContain("1 of 3 ready");
    expect(html).toContain(
      'Add knowledge (optional)<span class="sr-only">, optional</span>',
    );
    expect(html).toContain(
      'aria-label="Open Training: Add knowledge (optional)"',
    );
    expect(html).toMatch(
      /Voice runtime set up<span class="sr-only">, to do<\/span><span[^>]*>Talking to agents needs RUNTIME_SECRET.<\/span><\/span><\/li>/,
    );
    expect(html).toContain('aria-label="Open Voice: Choose a voice"');
    expect(html).not.toContain("All set");
  });

  test("replaces the checklist with All set when everything is done and it's live", () => {
    const html = render({
      isLive: true,
      readiness: baseProps.readiness.map((step) => ({ ...step, done: true })),
    });

    expect(html).toContain("All set: it&#x27;s online and taking calls.");
    expect(html).toContain("2 of 2 ready");
    expect(html).not.toContain('aria-labelledby="get-online"');
  });

  test("maps every configuration area to the tab that holds it", () => {
    const html = render();

    expect(html).toContain("Configuration");
    for (const area of [
      "Identity",
      "Voice and speech",
      "Languages",
      "Instructions and flow",
      "Call behavior",
      "Knowledge",
      "Integrations",
      "Outcomes",
      "Deployment",
    ])
      expect(html).toContain(area);
    for (const tab of ["settings", "training", "tools", "outcomes", "calls"])
      expect(html).toContain(`href="/agents/agent-1/${tab}"`);
  });

  test("renders live status with the supplied health and offline controls", () => {
    const html = render({
      agent: { ...baseProps.agent, status: "ONLINE" },
      isLive: true,
      healthControl: <button>Check health</button>,
      statusControls: <button>Take offline…</button>,
    });

    expect(html).toContain("Online");
    expect(html).toContain("Version 3 is in use and takes calls");
    expect(html).toContain("Check health");
    expect(html).toContain("Take offline…");
  });

  test("keeps status reasons and blocked activation explanations visible", () => {
    const html = render({
      agent: {
        ...baseProps.agent,
        status: "FAILED",
        statusReason: "The voice runtime could not start.",
      },
      blockedReason: "Review and approve the agent before it can go online.",
      statusControls: <button disabled>Go online</button>,
    });

    expect(html).toContain("The voice runtime could not start.");
    expect(html).toContain(
      "Review and approve the agent before it can go online.",
    );
    expect(html).toContain("disabled");
  });

  test("handles an empty spec with and without an available builder", () => {
    const withBuilder = render({
      role: "Not set yet",
      voice: null,
      languages: [],
      inUseVersion: null,
      purpose: null,
      objectives: [],
      workflowSteps: 0,
      actionCount: 0,
    });
    const withoutBuilder = render({
      purpose: null,
      objectives: [],
      workflowSteps: 0,
      actionCount: 0,
    });

    expect(withBuilder).toContain("Not designed yet");
    expect(withBuilder).toContain("Not set yet");
    expect(withBuilder).toContain("No approved version is deployed");
    expect(withoutBuilder).toContain("Not designed yet");
    expect(withoutBuilder).not.toContain("/builder");
  });

  test("constrains the operational workspace and reserves bottom clearance", () => {
    const html = render();

    expect(html).toContain("min-w-0");
    expect(html).toContain("w-full");
    expect(html).toContain("pb-16");
    expect(html).toContain("grid-cols-1");
    expect(html).not.toContain("overflow-x-hidden");
  });
});
