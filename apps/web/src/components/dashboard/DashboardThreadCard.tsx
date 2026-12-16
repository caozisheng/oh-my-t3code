import { useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { observeIntersection } from "../../lib/observeIntersection";
import { cn } from "../../lib/utils";
import type { ThreadStatusPill } from "../Sidebar.logic";
import { ThreadPanelCard } from "../chat/ThreadPanelCard";

export function DashboardThreadCard({
  title,
  subtitle,
  status,
  onOpen,
  children,
}: {
  title: string;
  subtitle: string;
  status: ThreadStatusPill | null;
  onOpen: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [nearViewport, setNearViewport] = useState(false);
  const observe = (element: HTMLDivElement | null) => {
    if (!element) return;
    return observeIntersection(element, (entry) => setNearViewport(entry.isIntersecting), {
      rootMargin: "400px",
    });
  };

  return (
    <ThreadPanelCard
      ref={observe}
      role="button"
      tabIndex={0}
      aria-label={gt`Open session ${{ title }}`}
      aria-description={gt`Double-click or press Enter to open this session.`}
      className={cn(
        "group/session relative h-[32rem] cursor-default outline-hidden ring-1 ring-inset ring-border/65 hover:ring-ring/50",
        "after:pointer-events-none after:absolute after:inset-0 after:z-20 after:hidden after:rounded-[inherit] after:border-2 after:border-white focus-within:after:block not-dark:after:ring-1 not-dark:after:ring-inset not-dark:after:ring-foreground/35",
        status?.pulse && "dashboard-session-running focus-within:before:hidden",
      )}
      onDoubleClick={(event) => {
        const target = event.target;
        const control =
          target instanceof Element
            ? target.closest(
                'button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [contenteditable="true"]',
              )
            : null;
        if (control !== null && control !== event.currentTarget) return;
        onOpen();
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          event.target instanceof HTMLElement &&
          event.currentTarget.contains(event.target)
        ) {
          event.target.blur();
          return;
        }
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " "))
          return;
        event.preventDefault();
        onOpen();
      }}
    >
      <div className="isolate min-h-0 flex-1 overflow-hidden group-focus-within/session:overflow-y-auto group-focus-within/session:overscroll-y-contain">
        <div className="sticky top-0 z-10 flex flex-col gap-1 border-b border-border/65 bg-(--dropdown-glass-surface) px-4 py-3">
          <h2 className="truncate text-sm font-medium">{title}</h2>
          <div className="flex min-w-0 items-center gap-2 text-2xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{subtitle}</span>
            {status ? (
              <span className={cn("flex shrink-0 items-center gap-1.5", status.colorClass)}>
                <span className={cn("size-1.5 rounded-full", status.dotClass)} aria-hidden />
                {messages(status.label)}
              </span>
            ) : null}
          </div>
        </div>
        {nearViewport ? children : <div className="h-32" aria-hidden />}
      </div>
    </ThreadPanelCard>
  );
}
