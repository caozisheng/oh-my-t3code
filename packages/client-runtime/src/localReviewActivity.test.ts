import { describe, expect, it } from "vite-plus/test";
import { RunId } from "@t3tools/contracts/baseSchemas";
import { resolveLocalReviewActivity } from "./localReviewActivity.ts";

const policy = { automatic: true, autoFix: true };
const review = {
  status: "completed" as const,
  verdict: "request_changes" as const,
  findingCount: 1,
  fixRunId: "repair",
};

describe("local review activity", () => {
  it("follows the exact repair run through queue, execution and termination", () => {
    for (const [status, expected] of [
      ["queued", "waiting_fix"],
      ["preparing", "waiting_fix"],
      ["running", "fixing"],
      ["waiting", "fixing"],
      ["completed", "waiting_review"],
      ["failed", "fix_failed"],
      ["interrupted", "fix_cancelled"],
      ["cancelled", "fix_cancelled"],
    ] as const) {
      expect(
        resolveLocalReviewActivity({
          review,
          policy,
          runs: [{ id: RunId.make("repair"), status }],
        }),
      ).toBe(expected);
    }
    expect(
      resolveLocalReviewActivity({
        review,
        policy,
        runs: [{ id: RunId.make("repair"), status: "running" }],
        runsSynchronized: false,
      }),
    ).toBe("unavailable");
    expect(
      resolveLocalReviewActivity({
        review,
        policy,
        runs: [{ id: RunId.make("unrelated"), status: "running" }],
      }),
    ).toBe("changes_requested");
    expect(
      resolveLocalReviewActivity({
        review: { ...review, status: "running", verdict: null },
        policy,
        runs: [{ id: RunId.make("repair"), status: "completed" }],
      }),
    ).toBe("reviewing");
    expect(
      resolveLocalReviewActivity({
        review: { ...review, status: "failed", verdict: null },
        policy,
        runs: [{ id: RunId.make("repair"), status: "running" }],
      }),
    ).toBe("failed");
  });

  it("shows recorded manual work while keeping disabled empty sessions quiet", () => {
    const disabled = { automatic: false, autoFix: false };
    expect(resolveLocalReviewActivity({ review: null, policy: disabled, runs: [] })).toBeNull();
    expect(resolveLocalReviewActivity({ review: null, policy, runs: [] })).toBe("waiting_review");
    expect(
      resolveLocalReviewActivity({
        review: { status: "completed", verdict: "approve", findingCount: 0 },
        policy: disabled,
        runs: [],
      }),
    ).toBe("approved");
    expect(
      resolveLocalReviewActivity({
        review: { status: "completed", verdict: "request_changes", findingCount: 1 },
        policy: disabled,
        runs: [{ id: RunId.make("unrelated"), status: "running" }],
      }),
    ).toBe("changes_requested");
  });
});
