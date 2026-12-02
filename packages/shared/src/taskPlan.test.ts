import { describe, expect, it } from "@effect/vitest";
import {
  currentPlanTask,
  currentTaskSubstep,
  taskIsCompleted,
  formatTaskPlan,
} from "./taskPlan.ts";

describe("task plan progress", () => {
  it("exposes child status and evidence in historical and agent-readable plans", () => {
    expect(
      formatTaskPlan([
        {
          id: "contract",
          text: "Extend the shared contract",
          status: "running",
          substeps: [
            {
              id: "schema",
              text: "Round-trip the wire payload",
              status: "completed",
              result: "Schema tests pass",
            },
          ],
        },
      ]),
    ).toBe(
      "[running] Extend the shared contract\n  [completed] Round-trip the wire payload\n    Schema tests pass",
    );
  });
  it("prioritizes an active child and retains its parent identity in a collapsed plan", () => {
    const steps = [
      { id: "queued", text: "Ship the release", status: "pending" },
      {
        id: "implementation",
        text: "Render execution steps",
        status: "completed",
        substeps: [
          { id: "contract", text: "Extend the shared contract", status: "completed" },
          { id: "web", text: "Render the web card", status: "running" },
        ],
      },
    ] as const;
    expect(currentPlanTask(steps)?.id).toBe("implementation");
    expect(currentTaskSubstep(steps[1])?.id).toBe("web");
    expect(taskIsCompleted(steps[1])).toBe(false);
    expect(currentTaskSubstep(steps[0])).toBeUndefined();
  });

  it("keeps flat task progress and returns no current task once all work completes", () => {
    const done = { id: "done", text: "Check the schema", status: "completed" } as const;
    const next = { id: "next", text: "Run focused tests", status: "pending" } as const;
    expect(currentPlanTask([done, next])).toBe(next);
    expect(currentPlanTask([done])).toBeUndefined();
    expect(taskIsCompleted(done)).toBe(true);
  });
});
