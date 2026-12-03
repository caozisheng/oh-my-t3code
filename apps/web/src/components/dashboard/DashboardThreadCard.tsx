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
        "h-[32rem] cursor-default outline-hidden ring-1 ring-inset ring-border/65 hover:ring-ring/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        status?.pulse && "dashboard-session-running",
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
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " "))
          return;
        event.preventDefault();
        onOpen();
      }}
    >
      <div className="flex shrink-0 flex-col gap-1 border-b border-border/65 px-4 py-3">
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
      <div className="min-h-0 flex-1">
        {nearViewport ? children : <div className="h-32" aria-hidden />}
      </div>
    </ThreadPanelCard>
  );
}
