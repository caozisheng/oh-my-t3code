import "~/index.css";

import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { DashboardThreadCard } from "./DashboardThreadCard";

it("opens a session on double-click or keyboard activation, while a single click stays on the dashboard", async () => {
  const open = vi.fn();
  const detailsAction = vi.fn();
  const status = {
    label: "Working",
    colorClass: "text-sky-600",
    dotClass: "bg-sky-500",
    pulse: true,
  };
  await using screen = await render(
    <DashboardThreadCard
      title="Session one"
      subtitle="Project · Machine"
      status={status}
      onOpen={open}
    >
      <button onClick={detailsAction}>Details action</button>
      <div role="switch" tabIndex={0} onClick={detailsAction}>
        Details switch
      </div>
      <details>
        <summary>Task details</summary>
        <p>Subtasks</p>
      </details>
    </DashboardThreadCard>,
  );
  const card = screen.getByRole("button", { name: "Open session Session one" });
  const detailsButton = screen.getByRole("button", { name: "Details action" });
  await userEvent.click(card);
  expect(open).not.toHaveBeenCalled();
  const selection = getComputedStyle(card.element(), "::after");
  expect(selection.display).toBe("block");
  expect(selection.borderColor).toBe("rgb(255, 255, 255)");
  expect(selection.pointerEvents).toBe("none");
  expect(getComputedStyle(card.element(), "::before").display).toBe("none");
  await userEvent.keyboard("{Escape}");
  expect(selection.display).toBe("none");
  expect(getComputedStyle(card.element(), "::before").display).not.toBe("none");
  await userEvent.dblClick(card);
  expect(open).toHaveBeenCalledTimes(1);
  await userEvent.click(detailsButton);
  expect(detailsAction).toHaveBeenCalledTimes(1);
  await userEvent.dblClick(detailsButton);
  expect(detailsAction).toHaveBeenCalledTimes(3);
  const detailsSwitch = screen.getByRole("switch", { name: "Details switch" });
  await userEvent.dblClick(detailsSwitch);
  expect(detailsAction).toHaveBeenCalledTimes(5);
  expect(open).toHaveBeenCalledTimes(1);
  const taskSummary = screen.getByText("Task details");
  await userEvent.click(taskSummary);
  expect(taskSummary.element().closest("details")).toHaveProperty("open", true);
  await userEvent.dblClick(taskSummary);
  expect(open).toHaveBeenCalledTimes(1);
  card.element().focus();
  await userEvent.keyboard("{Enter}");
  expect(open).toHaveBeenCalledTimes(2);
  await userEvent.keyboard(" ");
  expect(open).toHaveBeenCalledTimes(3);
});

it("marks running sessions for a breathing gold border but leaves idle sessions unmarked", async () => {
  const status = {
    label: "Working",
    colorClass: "text-sky-600",
    dotClass: "bg-sky-500",
    pulse: true,
  };
  await using running = await render(
    <DashboardThreadCard
      title="Running session"
      subtitle="Project · Machine"
      status={status}
      onOpen={() => {}}
    >
      <p>Running details</p>
    </DashboardThreadCard>,
  );
  const runningCard = running
    .getByRole("button", { name: "Open session Running session" })
    .element();
  expect(runningCard.className).toContain("dashboard-session-running");
  expect(getComputedStyle(runningCard, "::before").borderColor).toBe("rgb(245, 158, 11)");
  expect(getComputedStyle(runningCard, "::before").animationName).toBe(
    "dashboard-session-border-breathe",
  );
  const breathingKeyframes = Array.from(document.styleSheets)
    .flatMap((sheet) => Array.from(sheet.cssRules))
    .find((rule) => rule.cssText.includes("@keyframes dashboard-session-border-breathe"));
  expect(breathingKeyframes?.cssText).toContain("opacity");
  expect(breathingKeyframes?.cssText).not.toContain("transform");
  const runningBorderRule = Array.from(document.styleSheets)
    .flatMap((sheet) => Array.from(sheet.cssRules))
    .find((rule) => rule.cssText.includes(".dashboard-session-running"));
  expect(runningBorderRule?.cssText).toContain("prefers-reduced-motion: no-preference");

  await using idle = await render(
    <DashboardThreadCard
      title="Idle session"
      subtitle="Project · Machine"
      status={null}
      onOpen={() => {}}
    >
      <p>Idle details</p>
    </DashboardThreadCard>,
  );
  expect(
    idle.getByRole("button", { name: "Open session Idle session" }).element().className,
  ).not.toContain("dashboard-session-running");
});

it("loads only nearby session details and releases them as the grid scrolls", async () => {
  await using screen = await render(
    <StrictMode>
      <div data-dashboard-scroll style={{ height: 400, width: 600, overflowY: "auto" }}>
        {Array.from({ length: 12 }, (_, index) => (
          <DashboardThreadCard
            key={index}
            title={`Session ${index}`}
            subtitle="Project · Machine"
            status={null}
            onOpen={() => {}}
          >
            <p>{`Details ${index}`}</p>
          </DashboardThreadCard>
        ))}
      </div>
    </StrictMode>,
  );
  await expect.element(screen.getByText("Details 0", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Details 11");
  const scroll = screen.container.querySelector<HTMLElement>("[data-dashboard-scroll]")!;
  scroll.scrollTop = scroll.scrollHeight;
  await expect.element(screen.getByText("Details 11", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(screen.container.textContent).not.toContain("Details 0"));
});
