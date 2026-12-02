import { X } from "lucide-react";
import { useGT } from "gt-react";

import type { TaskListPlan } from "../../session-logic";
import { Button } from "../ui/button";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";

export function ThreadTodoPanel({
  plan,
  onClose,
}: {
  readonly plan: TaskListPlan | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <aside
      className="flex h-1/3 max-h-[33.333%] min-h-0 w-full shrink-0 flex-col border-t bg-background"
      data-thread-todo-panel
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-sm font-medium">
        <span className="min-w-0 flex-1 truncate">{gt("Todo")}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={gt("Close Todo panel")}
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </header>
      {plan ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <ThreadDetailsTasks plan={plan} compact={false} />
        </div>
      ) : (
        <p className="p-4 text-sm text-muted-foreground">
          {gt("No Todo list for this session yet.")}
        </p>
      )}
    </aside>
  );
}
