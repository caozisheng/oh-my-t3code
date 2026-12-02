import type {
  OrchestrationV2PlanArtifact,
  OrchestrationV2PlanStep,
  RunId,
} from "@t3tools/contracts";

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

// Snapshots do not load plans in run order, so the run ordinal decides which list is newest.
export function findLatestTaskList(
  projection: {
    readonly runs: ReadonlyArray<{ readonly id: RunId; readonly ordinal: number }>;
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
  return latest === null || latest.steps.length === 0 ? null : latest;
}
