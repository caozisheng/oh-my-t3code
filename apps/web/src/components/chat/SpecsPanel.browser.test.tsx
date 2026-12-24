import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { SpecsPanel } from "./SpecsPanel";

const query = vi.hoisted(() => ({
  value: {
    data: null as { nodes: readonly unknown[]; truncated: boolean } | null,
    error: null as string | null,
    isPending: true,
    refresh: vi.fn(),
  },
}));

vi.mock("~/state/query", () => ({ useEnvironmentQuery: () => query.value }));

it("keeps an empty Specs surface open until the user closes it", async () => {
  query.value = {
    data: null,
    error: null,
    isPending: true,
    refresh: vi.fn(),
  };
  const onClose = vi.fn();
  await using screen = await render(
    <SpecsPanel
      environmentId={EnvironmentId.make("environment")}
      cwd="C:/workspace"
      onOpenFile={() => {}}
      onClose={onClose}
    />,
  );
  await expect.element(screen.getByText("Loading specs…")).toBeVisible();
  expect(onClose).not.toHaveBeenCalled();

  query.value = {
    data: { nodes: [], truncated: false },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  };
  await screen.rerender(
    <SpecsPanel
      environmentId={EnvironmentId.make("environment")}
      cwd="C:/workspace"
      onOpenFile={() => {}}
      onClose={onClose}
    />,
  );

  await expect.element(screen.getByText("No specs found in this project.")).toBeVisible();
  expect(onClose).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Refresh specs" }).click();
  expect(query.value.refresh).toHaveBeenCalledOnce();
  await expect.element(screen.getByRole("region", { name: "Specs" })).toBeVisible();

  await screen.getByRole("button", { name: "Close Specs panel" }).click();
  expect(onClose).toHaveBeenCalledOnce();
});

it("keeps Specs open and retryable while workspace discovery fails", async () => {
  query.value = {
    data: null,
    error: "Workspace is unavailable",
    isPending: false,
    refresh: vi.fn(),
  };
  const onClose = vi.fn();
  await using _screen = await render(
    <SpecsPanel
      environmentId={EnvironmentId.make("environment")}
      cwd="C:/workspace"
      onOpenFile={() => {}}
      onClose={onClose}
    />,
  );

  await expect.element(page.getByText("Workspace is unavailableRetry")).toBeVisible();
  expect(onClose).not.toHaveBeenCalled();
});
