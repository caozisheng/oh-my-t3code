import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";

export function ThreadPanelCard({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      {...props}
      className={cn(
        "dropdown-glass isolate contain-paint flex max-h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl",
        className,
      )}
    />
  );
}
