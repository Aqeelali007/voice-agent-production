import { describe, expect, test } from "vitest";

import { homeSteps } from "./home-setup";

const done = (steps: ReturnType<typeof homeSteps>) =>
  Object.fromEntries(steps.map((s) => [s.id, s.done]));

describe("home setup steps", () => {
  test("a new workspace has everything to do", () => {
    expect(done(homeSteps({ agents: [], realCall: false }))).toEqual({
      hire: false,
      setup: false,
      online: false,
      call: false,
    });
  });

  test("an agent still being designed counts as hired, not set up", () => {
    const steps = homeSteps({
      agents: [{ status: "CONFIGURING", group: "setup" }],
      realCall: false,
    });
    expect(done(steps)).toMatchObject({
      hire: true,
      setup: false,
      online: false,
    });
  });

  test("an approved or offline agent is set up; an online one is live", () => {
    expect(
      done(
        homeSteps({
          agents: [{ status: "APPROVED", group: "setup" }],
          realCall: false,
        }),
      ),
    ).toMatchObject({ setup: true, online: false });
    expect(
      done(
        homeSteps({
          agents: [
            { status: "DRAFT", group: "setup" },
            { status: "ONLINE", group: "online" },
          ],
          realCall: true,
        }),
      ),
    ).toEqual({ hire: true, setup: true, online: true, call: true });
  });
});
