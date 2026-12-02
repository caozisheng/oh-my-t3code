import "~/index.css";

import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { DashboardThreadCard } from "./DashboardThreadCard";

it("opens a session on double-click or keyboard activation, while a single click stays on the dashboard", async () => {
  const open = vi.fn();
  await using screen = await render(
    <DashboardThreadCard
      title="Session one"
      subtitle="Project · Machine"
      status={null}
      onOpen={open}
    >
      <p>Session details</p>
    </DashboardThreadCard>,
  );
  const card = screen.getByRole("button", { name: "Open session Session one" });
  await userEvent.click(card);
  expect(open).not.toHaveBeenCalled();
  await userEvent.dblClick(card);
  expect(open).toHaveBeenCalledTimes(1);
  card.element().focus();
  await userEvent.keyboard("{Enter}");
  expect(open).toHaveBeenCalledTimes(2);
  await userEvent.keyboard(" ");
  expect(open).toHaveBeenCalledTimes(3);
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
