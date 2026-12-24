import type {
  OrchestrationV2PlanArtifact,
  OrchestrationV2PlanStep,
  OrchestrationV2RunStatus,
} from "@t3tools/contracts/orchestrationV2";
import type { RunId } from "@t3tools/contracts/baseSchemas";

export type TaskListPlan = Extract<OrchestrationV2PlanArtifact, { readonly kind: "todo_list" }>;

export function formatTaskPlan(steps: ReadonlyArray<OrchestrationV2PlanStep>) {
  return steps
    .flatMap((task) => [
      `[${task.status}] ${task.text}`,
      ...(task.result ? [`  ${task.result}`] : []),
      ...(task.substeps?.flatMap((step) => [
        `  [${step.status}] ${step.text}`,
        ...(step.result ? [`    ${step.result}`] : []),
      ]) ?? []),
    ])
    .join("\n");
}

export function currentTaskSubstep(task: OrchestrationV2PlanStep) {
  return (
    task.substeps?.find((step) => step.status === "running") ??
    task.substeps?.find((step) => step.status === "pending")
  );
}

export function taskIsCompleted(task: OrchestrationV2PlanStep) {
  return (
    task.status === "completed" &&
    (task.substeps?.every((step) => step.status === "completed") ?? true)
  );
}

export function currentPlanTask(steps: ReadonlyArray<OrchestrationV2PlanStep>) {
  return (
    steps.find(
      (task) =>
        task.substeps?.some((step) => step.status === "running") || task.status === "running",
    ) ?? steps.find((task) => !taskIsCompleted(task))
  );
}

const TASK_LIST_LIVE_RUN_STATUSES = new Set<OrchestrationV2RunStatus>([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

// Snapshots do not load plans in run order, so the run ordinal decides which list is newest.
// A later run can report an earlier list; older servers omit that reporter identity.
export function findLatestTaskList(
  projection: {
    readonly runs: ReadonlyArray<{
      readonly id: RunId;
      readonly ordinal: number;
      readonly status: OrchestrationV2RunStatus;
    }>;
    readonly plans: ReadonlyArray<OrchestrationV2PlanArtifact>;
  } | null,
): TaskListPlan | null {
  if (projection === null) return null;
  const runOrdinals = new Map<RunId | null, number>(
    projection.runs.map((run) => [run.id, run.ordinal]),
  );
  let latest: TaskListPlan | null = null;
  for (const plan of projection.plans) {
    if (plan.kind !== "todo_list" || plan.status === "superseded") continue;
    if (
      latest === null ||
      (runOrdinals.get(plan.runId) ?? -1) >= (runOrdinals.get(latest.runId) ?? -1)
    ) {
      latest = plan;
    }
  }
  if (latest === null || latest.steps.length === 0) return null;
  const isLive = (run: { readonly status: OrchestrationV2RunStatus }) =>
    TASK_LIST_LIVE_RUN_STATUSES.has(run.status);
  const reporterId = latest.reportedByRunId ?? latest.runId;
  const reporter = projection.runs.find((run) => run.id === reporterId);
  if (reporter === undefined || isLive(reporter)) return latest;
  if (latest.reportedByRunId === undefined && projection.runs.some(isLive)) return latest;
  return {
    ...latest,
    steps: latest.steps.map((task) => ({
      ...task,
      status: task.status === "running" ? "pending" : task.status,
      ...(task.substeps
        ? {
            substeps: task.substeps.map((step) =>
              step.status === "running" ? { ...step, status: "pending" } : step,
            ),
          }
        : {}),
    })),
  };
}
