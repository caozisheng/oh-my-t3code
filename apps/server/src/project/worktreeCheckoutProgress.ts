import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { CreateWorktreeProgress } from "../vcs/GitVcsDriver.ts";
import type { WorktreeSetupTracker } from "./WorktreeSetupTracker.ts";
import { parseGitCloneProgressLine } from "./gitCloneProgress.ts";

export function worktreeCheckoutProgress(
  setupTracker: WorktreeSetupTracker["Service"],
  threadId: ThreadId,
): CreateWorktreeProgress {
  let submoduleProgressReportedAt = Number.NEGATIVE_INFINITY;
  return {
    onCheckoutProgress: (progress) =>
      setupTracker.stage(threadId, "checkout", { percent: progress.percent }),
    onSubmodulesStarted: () =>
      setupTracker
        .stageStatus(threadId, "checkout", "done")
        .pipe(Effect.andThen(setupTracker.stageStatus(threadId, "submodules", "running"))),
    onSubmodulesDisabled: ({ source }) =>
      setupTracker.stageStatus(threadId, "submodules", "skipped", `disabled in ${source}`),
    onSubmoduleLine: (line) => {
      // Paths may contain quotes; git closes the path with "': ".
      const submodulePath = /^\s*Submodule path '(.+)': /.exec(line)?.[1];
      if (submodulePath !== undefined) {
        return setupTracker.stage(threadId, "submodules", { detail: submodulePath });
      }
      if (parseGitCloneProgressLine(line) === null) return Effect.void;
      // Git redraws on every percent; hold the websocket to one update a second.
      return Effect.flatMap(Clock.currentTimeMillis, (now) => {
        if (now - submoduleProgressReportedAt < 1000) return Effect.void;
        submoduleProgressReportedAt = now;
        return setupTracker.stage(threadId, "submodules", {
          detail: line.trim().replace(/\s+/g, " "),
        });
      });
    },
    onSubmodulesFinished: ({ ok, detail }) =>
      setupTracker.stageStatus(
        threadId,
        "submodules",
        ok ? "done" : "warning",
        ok ? undefined : (detail ?? "submodule checkout failed"),
      ),
  };
}

export const finishWorktreeCheckout = Effect.fn("finishWorktreeCheckout")(function* (
  setupTracker: WorktreeSetupTracker["Service"],
  threadId: ThreadId,
  worktree: { readonly path: string; readonly refName: string },
  leftOutDetail: string | undefined,
) {
  yield* setupTracker.update(threadId, (snapshot) => ({
    ...snapshot,
    worktreePath: worktree.path,
    branch: worktree.refName,
    stages: snapshot.stages.map((stage) =>
      stage.id === "submodules" && stage.status === "pending"
        ? { ...stage, status: "skipped", detail: "none" }
        : stage,
    ),
  }));
  yield* leftOutDetail === undefined
    ? setupTracker.stageStatus(threadId, "checkout", "done")
    : setupTracker.stageStatus(threadId, "checkout", "warning", leftOutDetail);
});
