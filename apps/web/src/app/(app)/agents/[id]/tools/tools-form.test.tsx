import type { Tool } from "@voice/agent-config";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { ToolsForm } from "./tools-form";

vi.mock("./actions", () => ({
  connectToolsAction: vi.fn(),
  mapToolsAction: vi.fn(),
}));

const book: Tool = {
  id: "book_appointment",
  name: "Book an appointment",
  description: "Books it.",
  input_schema: {
    type: "object",
    required: ["booking_date"],
    properties: { booking_date: { type: "string" } },
  },
  integration_id: null,
};

describe("the generic tools' Calls dropdown", () => {
  test("lists the connected native actions next to Custom APIs, and says why an unconnected tool can't run", () => {
    const html = renderToStaticMarkup(
      <ToolsForm
        agentId="11111111-1111-4111-8111-111111111111"
        tools={[book]}
        integrations={[
          {
            id: "33333333-3333-4333-8333-333333333333",
            label: "CRM · POST crm.test",
          },
        ]}
        nativeChoices={[
          {
            connectionId: "22222222-2222-4222-8222-222222222222",
            actionId: "create_event",
            label: "Google Calendar · Book an appointment",
          },
        ]}
      />,
    );
    expect(html).toContain("Google Calendar · Book an appointment");
    expect(html).toContain("CRM · POST crm.test");
    expect(html).toContain("Match to connected apps");
    expect(html).toMatch(/can(&#x27;|&#39;|')t use this until you choose/);
  });
});
