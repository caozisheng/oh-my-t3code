import { StrictMode } from "react";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { userEvent } from "vite-plus/test/browser";
import { selectThreadPanelOpen } from "../../rightPanelStore";
const popoverOpen = (threadRef: ScopedThreadRef) =>
  selectThreadPanelOpen(
    useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
    threadRef,
    "popover",
  );

const threadA: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-a"),
};

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: () => ({ data: null, error: null }) as never,
}));
const threadB: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-b"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

function setup() {
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => anchor.remove(),
  };
}

function Card({
  threadRef,
  inline,
  fixture,
  rows = 1,
  automationRows = 0,
  serverOverflowRows = 0,
  issueListRows = 0,
  footerRows = 0,
  readOnly = false,
  onControl = () => {},
  onMeasure = () => {},
}: {
  threadRef: ScopedThreadRef;
  inline: boolean;
  fixture: ReturnType<typeof setup>;
  /** Rows of 100px shown at full density. Compact always takes 50px. */
  rows?: number;
  /** Rows of 100px in an automations list shown at full density. */
  automationRows?: number;
  /** Rows of 100px that expanded server lists add, which density ignores. */
  serverOverflowRows?: number;
  /** Rows of 100px that expanded linked issues add, which density ignores. */
  issueListRows?: number;
  footerRows?: number;
  readOnly?: boolean;
  onControl?: () => void;
  onMeasure?: (measurement: { fullContentHeight: number }) => void;
}) {
  return (
    // The web root renders in StrictMode, which re-runs ref callbacks on every mount.
    <StrictMode>
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          measureDetailsCard: onMeasure,
          detailsCardTopInset: 0,
          preferredDetailsCard: placement,
          detailsCardPlacement: inline ? placement : null,
        }}
      >
        <ThreadDetailsCard
          threadRef={threadRef}
          anchor={fixture.anchor}
          handle={fixture.handle}
          contentKey={String(rows)}
          readOnly={readOnly}
          footer={
            footerRows > 0 ? (
              <div style={{ height: footerRows * 100 }}>
                <button type="button" onClick={onControl}>
                  Todo action
                </button>
              </div>
            ) : undefined
          }
        >
          {(density) => (
            <>
              <p style={{ height: density === "full" ? rows * 100 : 50 }}>
                Details for {threadRef.threadId}
              </p>
              <button
                type="button"
                aria-roledescription="sortable"
                aria-pressed="false"
                onClick={onControl}
              >
                Grip
              </button>
              {density === "full" && automationRows > 0 ? (
                <section data-thread-automations-panel style={{ height: automationRows * 100 }} />
              ) : null}
              {density === "full" && serverOverflowRows > 0 ? (
                <div
                  data-thread-details-server-overflow
                  style={{ height: serverOverflowRows * 100 }}
                />
              ) : null}
              {issueListRows > 0 ? (
                <div data-thread-details-issue-list style={{ height: issueListRows * 100 }} />
              ) : null}
            </>
          )}
        </ThreadDetailsCard>
      </ChatCanvasContext>
    </StrictMode>
  );
}

it("stays open once opened", async () => {
  using fixture = setup();
  await using _screen = await render(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, "popover", true));
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  expect(popoverOpen(threadB)).toBe(true);
});

it("keeps read-only details inert while allowing footer controls", async () => {
  using fixture = setup();
  const measure = vi.fn();
  const onControl = vi.fn();
  await using screen = await render(
    <>
      <Card
        threadRef={threadB}
        inline={false}
        fixture={fixture}
        readOnly
        footerRows={1}
        onControl={onControl}
        onMeasure={measure}
      />
    </>,
  );

  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  expect(screen.getByRole("button", { name: "Grip" }).element().closest("[inert]")).not.toBeNull();
  const control = screen.getByRole("button", { name: "Todo action" });
  expect(control.element().closest("[inert]")).toBeNull();
  await userEvent.click(control);
  expect(onControl).toHaveBeenCalledTimes(1);
  expect(popoverOpen(threadB)).toBe(false);
  expect(measure).not.toHaveBeenCalled();
});

it("includes the Todo footer when reporting card height to the preview canvas", async () => {
  using fixture = setup();
  const measure = vi.fn();
  await using screen = await render(
    <Card threadRef={threadB} inline fixture={fixture} footerRows={1} onMeasure={measure} />,
  );
  await vi.waitFor(() =>
    expect(measure.mock.lastCall?.[0].fullContentHeight).toBeGreaterThanOrEqual(200),
  );
  await screen.rerender(
    <Card threadRef={threadB} inline fixture={fixture} footerRows={2} onMeasure={measure} />,
  );
  await vi.waitFor(() => expect(measure.mock.lastCall?.[0].fullContentHeight).toBeGreaterThan(200));
});

it("moves an open popup inline, and reopens the popup from the flag", async () => {
  using fixture = setup();
  await using screen = await render(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  const setOpen = (open: boolean) =>
    act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, "popover", open));
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();

  useRightPanelStore.getState().setThreadPanelOpen(threadB, "inline", false);
  await screen.rerender(<Card threadRef={threadB} inline fixture={fixture} />);
  await expect
    .element(
      screen.getByRole("region", { name: "Thread details" }).getByText("Details for thread-b"),
    )
    .toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(popoverOpen(threadB)).toBe(false);
  await setOpen(false);

  await screen.rerender(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
});

it("does not reopen the popover when the card returns from inline mode", async () => {
  using fixture = setup();
  await using screen = await render(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, "popover", true));
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();

  useRightPanelStore.getState().setThreadPanelOpen(threadB, "inline", false);
  await screen.rerender(<Card threadRef={threadB} inline fixture={fixture} />);
  await expect
    .element(
      screen.getByRole("region", { name: "Thread details" }).getByText("Details for thread-b"),
    )
    .toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(popoverOpen(threadB)).toBe(false);

  await screen.rerender(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
  expect(popoverOpen(threadB)).toBe(false);
});

it("removes the leaving thread's popup on a thread switch", async () => {
  using fixture = setup();
  await using screen = await render(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, "popover", true));
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();

  await screen.rerender(<Card threadRef={threadA} inline={false} fixture={fixture} />);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
  await expect.element(page.getByText("Details for thread-a")).not.toBeInTheDocument();
});

it("keeps the popover open when Escape cancels a block drag", async () => {
  using fixture = setup();
  await using _screen = await render(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, "popover", true));
  const grip = page.getByRole("button", { name: "Grip" }).element();
  grip.setAttribute("aria-pressed", "true");
  grip.focus();
  await userEvent.keyboard("{Escape}");
  expect(popoverOpen(threadB)).toBe(true);
  grip.setAttribute("aria-pressed", "false");
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => popoverOpen(threadB)).toBe(false);
});

it("reopens after a normal close", async () => {
  using fixture = setup();
  await using _screen = await render(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  const setOpen = (open: boolean) =>
    act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, "popover", open));
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  await setOpen(false);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
});
