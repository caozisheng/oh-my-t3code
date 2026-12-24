import "~/index.css";
import { NodeId, PlanId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";
import type { TaskListPlan } from "@t3tools/shared/taskPlan";

it("shows all tasks by default and preserves user collapse through progress updates", async () => {
  const plan: TaskListPlan = {
    id: PlanId.make("plan-tasks"),
    threadId: ThreadId.make("thread-tasks"),
    runId: null,
    nodeId: NodeId.make("node-tasks"),
    kind: "todo_list",
    status: "active",
    steps: [
      {
        id: "contract",
        text: "Support nested execution steps",
        status: "running",
        substeps: [
          {
            id: "schema",
            text: "Extend the shared contract",
            status: "completed",
            result: "Schema round-trip passes",
          },
          { id: "ui", text: "Render child progress", status: "running" },
        ],
      },
      { id: "verify", text: "Verify the rendered tasks", status: "pending" },
    ],
  };
  await using screen = await render(<ThreadDetailsTasks plan={plan} compact={false} />);
  expect(document.querySelectorAll("[data-thread-details-task-list] > li")).toHaveLength(2);
  await expect
    .element(page.getByText("Render child progress", { exact: true }).first())
    .toBeVisible();
  await expect.element(page.getByText("Schema round-trip passes")).not.toBeVisible();

  const summary = document.querySelector<HTMLElement>("summary")!;
  summary.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Schema round-trip passes")).toBeVisible();

  const finished: TaskListPlan = {
    ...plan,
    steps: [
      {
        ...plan.steps[0]!,
        substeps: plan.steps[0]!.substeps!.map((step) => ({ ...step, status: "completed" })),
      },
    ],
  };
  await screen.rerender(<ThreadDetailsTasks plan={finished} compact={false} />);
  await expect.element(page.getByText("Schema round-trip passes")).toBeVisible();
  expect(document.querySelector("details")?.open).toBe(true);
  summary.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Schema round-trip passes")).not.toBeVisible();
});
