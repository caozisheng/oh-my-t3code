import { EnvironmentId } from "@t3tools/contracts";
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

it("closes the Specs surface when discovery confirms there are no specs", async () => {
  query.value = {
    data: { nodes: [], truncated: false },
    error: null,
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

  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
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

  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(onClose).not.toHaveBeenCalled();
});
