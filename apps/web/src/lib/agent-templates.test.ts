import { AGENT_TYPES } from "@voice/agent-config";
import { describe, expect, test } from "vitest";

import { AGENT_TEMPLATES } from "@/lib/agent-templates";

describe("industry templates", () => {
  test("the brief's eight templates, each with an agent type and a starting description", () => {
    expect(AGENT_TEMPLATES.map((t) => [t.name, t.type])).toEqual([
      ["Real Estate Sales", "real_estate"],
      ["Customer Support", "customer_support"],
      ["Commercial Gas Enquiry", "sales"],
      ["Appointment Booking", "appointment_booking"],
      ["Education Admissions", "lead_generation"],
      ["Restaurant Reservation", "appointment_booking"],
      ["Lead Qualification", "lead_generation"],
      ["Payment Reminder", "custom"],
    ]);
    expect(new Set(AGENT_TEMPLATES.map((t) => t.id)).size).toBe(8);
    for (const t of AGENT_TEMPLATES) {
      expect(AGENT_TYPES).toContain(t.type);
      expect(t.explanation.length).toBeGreaterThan(10);
      // what "Continue" accepts (the start action: 10 to 2,000 characters)
      expect(t.prompt.trim().length).toBeGreaterThanOrEqual(10);
      expect(t.prompt.length).toBeLessThanOrEqual(2000);
    }
  });

  test("no template invents prices, hours or numbers: the builder asks for them", () => {
    for (const t of AGENT_TEMPLATES) {
      expect(t.prompt).not.toMatch(/\d|₹|\brs\b|rupee|\b[ap]\.?m\b|o'clock/i);
      expect(t.prompt).toMatch(/\[your [^\]]+\]/); // a placeholder to fill in
    }
  });
});
