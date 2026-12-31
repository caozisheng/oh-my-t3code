import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";
import { CheckIcon, ChevronDownIcon, CircleDotIcon, CircleIcon } from "lucide-react";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { useState } from "react";
import { textDirection } from "~/textDirection";
import { cn } from "../../lib/utils";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import type { TaskListPlan } from "../../session-logic";
import { Button } from "../ui/button";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { currentPlanTask, currentTaskSubstep, taskIsCompleted } from "@t3tools/shared/taskPlan";

const STATUS_LABEL = {
  pending: msg({ context: "task step that has not started" })`Pending`,
  running: msg("Running"),
  completed: msg("Completed"),
} satisfies Record<OrchestrationV2PlanStep["status"], string | Msg>;

/** The agent's latest task list; collapsed, or in a short card, it keeps only the current step. */
export function ThreadDetailsTasks({
  plan,
  compact,
  title,
}: {
  readonly plan: TaskListPlan;
  readonly compact: boolean;
  readonly title?: string;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(true);
  const done = plan.steps.filter(taskIsCompleted).length;
  const current = currentPlanTask(plan.steps);
  const count = (
    <span
      className={cn(
        "text-2xs font-medium tabular-nums",
        done === plan.steps.length ? "text-success-foreground" : "text-muted-foreground",
      )}
    >
      {done}/{plan.steps.length}
    </span>
  );

  if (compact) {
    const label = (current && currentTaskSubstep(current)?.text) ?? current?.text ?? gt`All done`;
    return (
      <ThreadDetailsSection
        headingId="thread-details-tasks-heading"
        title={title ?? gt`Tasks`}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <div className="flex h-6 min-w-0 items-center gap-2 px-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">{title ?? gt`Tasks`}</span>
          <span
            className="min-w-0 flex-1 truncate text-left text-foreground/80"
            dir={textDirection(label)}
          >
            {label}
          </span>
          {count}
        </div>
      </ThreadDetailsSection>
    );
  }

  return (
    <ThreadDetailsSection
      headingId="thread-details-tasks-heading"
      title={title ?? gt`Tasks`}
      actions={
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt`Collapse tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
              : gt`Expand tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
          }
          onClick={() => setExpanded((value) => !value)}
        >
          {count}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
        </Button>
      }
    >
      <ul
        data-thread-details-task-list
        aria-keyshortcuts="Space Shift+Space"
        className="relative flex max-h-48 flex-col overflow-y-auto text-xs"
      >
        {!expanded && !current ? (
          <li className="px-2.5 py-1 text-muted-foreground/60">{gt`All done`}</li>
        ) : null}
        {(expanded ? plan.steps : current ? [current] : []).map((step) => (
          <li key={step.id} className="min-w-0 px-2.5 py-1">
            {step.substeps?.length ? (
              <details className="group/task">
                <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  <div className="flex items-start gap-2">
                    <TaskStepContent step={step} />
                    <span className="shrink-0 text-3xs/4 text-muted-foreground tabular-nums">
                      {step.substeps.filter((child) => child.status === "completed").length}/
                      {step.substeps.length}
                    </span>
                    <ChevronDownIcon
                      aria-hidden
                      className="mt-0.5 size-3 shrink-0 -rotate-90 group-open/task:rotate-0"
                    />
                  </div>
                  {currentTaskSubstep(step) ? (
                    <p className="mt-0.5 pl-5.5 wrap-anywhere text-muted-foreground group-open/task:hidden">
                      {currentTaskSubstep(step)?.text}
                    </p>
                  ) : null}
                </summary>
                <ul className="mt-1 ml-1.5 border-l border-border/50 pl-3">
                  {step.substeps.map((child) => (
                    <li key={child.id} className="py-1">
                      <div className="flex min-w-0 items-start gap-2">
                        <TaskStepContent step={child} />
                      </div>
                      {child.result ? (
                        <p className="mt-0.5 pl-5.5 wrap-anywhere text-muted-foreground">
                          {child.result}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : (
              <div className="flex min-w-0 items-start gap-2">
                <TaskStepContent step={step} />
              </div>
            )}
            {step.result ? (
              <p className="mt-0.5 pl-5.5 wrap-anywhere text-muted-foreground">{step.result}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </ThreadDetailsSection>
  );
}

function TaskStepContent({ step }: { readonly step: OrchestrationV2PlanStep }) {
  const m = useMessages();
  return (
    <>
      <span
        aria-hidden
        className={cn(
          "flex h-4 shrink-0 items-center [&>svg]:size-3.5",
          step.status === "completed"
            ? "text-success"
            : step.status === "running"
              ? "text-primary"
              : "text-muted-foreground/40",
        )}
      >
        {step.status === "completed" ? (
          <CheckIcon />
        ) : step.status === "running" ? (
          <CircleDotIcon />
        ) : (
          <CircleIcon />
        )}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 wrap-anywhere",
          step.status === "completed"
            ? "text-muted-foreground/60"
            : step.status === "running"
              ? "text-foreground/90"
              : "text-muted-foreground",
        )}
      >
        <span className="sr-only">{m(STATUS_LABEL[step.status])}: </span>
        {step.text}
      </span>
      {step.durationMs !== undefined ? (
        <span className="shrink-0 text-3xs/4 text-muted-foreground/50 tabular-nums">
          {formatDuration(step.durationMs, m)}
        </span>
      ) : null}
    </>
  );
}
