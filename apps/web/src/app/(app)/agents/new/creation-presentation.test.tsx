import type { ComponentProps, ReactElement, ReactNode } from "react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { AGENT_TEMPLATES } from "@/lib/agent-templates";

import { StartForm } from "./start-form";

const hooks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  setters: [] as ((next: unknown) => void)[],
}));

// The app has no browser DOM. Keep state in a small store so static markup and
// direct handler calls exercise the real component contracts.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useRef: (initial: unknown) => ({ current: initial }),
    useState: (initial: unknown) => {
      const index = hooks.cursor++;
      if (!(index in hooks.values)) hooks.values[index] = initial;
      hooks.setters[index] ??= (next: unknown) => {
        hooks.values[index] =
          typeof next === "function"
            ? (next as (current: unknown) => unknown)(hooks.values[index])
            : next;
      };
      return [hooks.values[index], hooks.setters[index]] as const;
    },
  };
});

const source = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(name, import.meta.url)),
    "utf8",
  ).replaceAll("&#x27;", "'");

type El = ReactElement<{
  children?: ReactNode | ((control: { id: string }) => ReactNode);
  onClick?: () => void;
  name?: string;
  value?: string;
  checked?: boolean;
  "aria-pressed"?: boolean;
  [key: string]: unknown;
}>;

function find(node: ReactNode, match: (el: El) => boolean): El | undefined {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, match);
      if (found) return found;
    }
    return undefined;
  }
  if (!("props" in node)) return undefined;
  const el = node as El;
  if (match(el)) return el;
  const children = el.props.children;
  if (typeof children === "function") {
    return find(children({ id: el.props.id as string }), match);
  }
  return find(children, match);
}

const resetHooks = () => {
  hooks.cursor = 0;
  hooks.values = [];
  hooks.setters = [];
};

type FormProps = ComponentProps<typeof StartForm>;
const props = (over: Partial<FormProps> = {}): FormProps => ({
  inputs: { type: null, description: "", language: null },
  onChange: vi.fn(),
  onGenerate: vi.fn(),
  error: null,
  result: null,
  pending: false,
  disabled: false,
  ...over,
});
const renderStart = (over: Partial<FormProps> = {}) => {
  resetHooks();
  return renderToStaticMarkup(<StartForm {...props(over)} />).replaceAll(
    "&#x27;",
    "'",
  );
};

beforeEach(() => {
  resetHooks();
  vi.stubGlobal("window", { confirm: vi.fn(() => true) });
});

describe("agent creation presentation", () => {
  test("distinguishes missing configuration from a configured builder", () => {
    const page = source("./page.tsx");

    expect(page).toContain('role="alert"');
    expect(page).toContain("The agent builder isn&apos;t set up yet");
    expect(page).toContain("SARVAM_API_KEY");
    expect(page).toContain("ANTHROPIC_API_KEY");
    expect(page).toContain("restart the dashboard");
    expect(page).toContain("{!configured &&");
    expect(page).toContain("configured={configured}");
  });

  test("configured presentation enables the form and has no setup alert", () => {
    const html = renderStart();

    expect(html).not.toContain("The agent builder isn");
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("disabled=");
  });

  test("disabled presentation reflects the missing-config contract", () => {
    const html = renderStart({ disabled: true });

    expect(html).toContain("Generate Agent");
    expect(html).toContain("disabled");
    expect(html).toContain("Templates");
  });

  test("renders every template with an unpicked state", () => {
    const html = renderStart();

    for (const template of AGENT_TEMPLATES) {
      expect(html).toContain(template.name);
    }
    expect(html).not.toContain('aria-pressed="true"');
    expect(html).toContain('aria-pressed="false"');
  });

  test("choosing a template sets picked, type and description, and keeps the language", () => {
    resetHooks();
    const form = props({
      inputs: { type: null, description: "", language: "te-IN" },
      onChange: (inputs) => void (form.inputs = inputs),
    });
    const ui = () => {
      hooks.cursor = 0;
      return StartForm(form);
    };

    const templateButton = find(
      ui(),
      (el) => typeof el.props["aria-pressed"] === "boolean",
    )!;
    expect(templateButton.props["aria-pressed"]).toBe(false);

    templateButton.props.onClick?.();
    hooks.cursor = 0;

    const rerendered = ui();
    const picked = find(rerendered, (el) => el.props["aria-pressed"] === true)!;
    expect(picked.props["aria-pressed"]).toBe(true);
    expect(picked.props.className).toContain("border-primary");
    expect(picked.props.className).toContain("ring-1");

    const typeRadio = find(
      rerendered,
      (el) => el.props.name === "type" && el.props.value === "real_estate",
    )!;
    expect(typeRadio.props.checked).toBe(true);

    const description = find(
      rerendered,
      (el) => el.props.name === "description",
    )!;
    expect(description.props.value).toBe(AGENT_TEMPLATES[0]!.prompt);
    expect(form.inputs.language).toBe("te-IN");
    expect(window.confirm).not.toHaveBeenCalled();

    hooks.cursor = 0;
    const html = renderToStaticMarkup(<StartForm {...form} />)
      .replaceAll("<!-- -->", "")
      .replaceAll("&#x27;", "'");
    expect(html).toContain('aria-pressed="true"');
  });

  test("a template replaces the owner's own words only if they agree, but another template's freely", () => {
    vi.mocked(window.confirm).mockReturnValue(false);
    const pick = (description: string) => {
      resetHooks();
      const form = props({
        inputs: { type: null, description, language: null },
      });
      find(
        StartForm(form),
        (el) => typeof el.props["aria-pressed"] === "boolean",
      )!.props.onClick?.();
      return form.onChange;
    };
    expect(pick("My own words")).not.toHaveBeenCalled();
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(pick(AGENT_TEMPLATES[1]!.prompt)).toHaveBeenCalledOnce();
    expect(window.confirm).toHaveBeenCalledOnce();
  });

  test("the language is its own choice and never changes the description", () => {
    const form = props({
      inputs: { type: null, description: "We run a clinic. ", language: null },
    });
    const picker = find(StartForm(form), (el) => el.props.id === "language")!
      .props as unknown as ComponentProps<"select">;
    const choose = (value: string) =>
      picker.onChange!({ target: { value } } as Parameters<
        NonNullable<typeof picker.onChange>
      >[0]);
    choose("hi-IN");
    expect(form.onChange).toHaveBeenLastCalledWith({
      ...form.inputs,
      language: "hi-IN",
    });
    choose("");
    expect(form.onChange).toHaveBeenLastCalledWith(form.inputs);
    const html = renderStart();
    expect(html).toContain("Not sure yet");
    for (const name of ["Telugu", "Hindi", "English"])
      expect(html).toContain(`>${name}</option>`);
  });

  test("pending copy is explicit and keeps the form disabled", () => {
    const html = renderStart({ pending: true });

    expect(html).toContain("Starting…");
    expect(html).not.toContain(">Generate Agent");
    expect(html).toContain("disabled");
  });

  test("errors use an alert, mark the description and offer Try again", () => {
    const html = renderStart({ error: "Couldn't create the agent." });

    expect(html).toContain('role="alert"');
    expect(html).toContain("Couldn't create the agent.");
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain("Try again");
    expect(html).not.toContain("Generate Agent");
  });

  test("the heading can take focus when the owner comes back to this step", () => {
    expect(renderStart()).toMatch(/<h2 id="creation-step" tabindex="-1"/);
  });

  test("uses 320-safe responsive and long-text classes", () => {
    const start = source("./start-form.tsx");
    const html = renderStart();

    expect(start).toContain("sm:grid-cols-2");
    expect(start).toContain("lg:grid-cols-3");
    expect(start).toContain("min-w-0");
    expect(start).toContain("wrap-break-word");
    expect(html).toContain("flex-wrap");
    expect(html).toContain("min-w-0");
    expect(html).not.toContain("overflow-x-hidden");
  });
});
