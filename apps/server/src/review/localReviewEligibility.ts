export function shouldReviewCompletedRun(input: {
  readonly status: string;
  readonly checkpointId: string | null;
  readonly activeRunId: string | null;
  readonly pendingChildren: number;
  readonly queuedRuns: number;
  readonly interrupted: boolean;
  readonly hasChanges: boolean;
}) {
  return (
    input.status === "completed" &&
    input.checkpointId !== null &&
    input.activeRunId === null &&
    input.pendingChildren === 0 &&
    input.queuedRuns === 0 &&
    !input.interrupted &&
    input.hasChanges
  );
}
