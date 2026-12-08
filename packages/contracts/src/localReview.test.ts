import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { LocalReviewOutput } from "./localReview.ts";

describe("LocalReviewOutput", () => {
  const decodeOutput = Schema.decodeUnknownSync(LocalReviewOutput);
  const decode = (output: Record<string, unknown>) =>
    decodeOutput({ inspectionComplete: true, ...output });

  it("requires actionable findings for changes and rejects approvals carrying findings", () => {
    expect(() => decode({ verdict: "request_changes", summary: "A bug", findings: [] })).toThrow();
    const finding = {
      severity: "bug",
      body: "An empty input throws.",
      path: "src/a.ts",
      startLine: 2,
    };
    expect(
      decode({ verdict: "request_changes", summary: "A bug", findings: [finding] }).findings,
    ).toHaveLength(1);
    expect(() => decode({ verdict: "approve", summary: "Fine", findings: [finding] })).toThrow();
    expect(decode({ verdict: "approve", summary: "Checked", findings: [] }).verdict).toBe(
      "approve",
    );
    expect(() =>
      decode({ verdict: "approve", inspectionComplete: false, summary: "Blocked", findings: [] }),
    ).toThrow();
    expect(
      decode({
        verdict: "blocked",
        inspectionComplete: false,
        summary: "Read access denied",
        findings: [],
      }).verdict,
    ).toBe("blocked");
    expect(() =>
      decodeOutput({ verdict: "approve", summary: "Not inspected", findings: [] }),
    ).toThrow();
  });

  it("rejects unsafe paths and malformed locations while allowing design-level findings", () => {
    const output = (location: Record<string, unknown>) => ({
      verdict: "request_changes",
      summary: "Missing boundary",
      findings: [{ severity: "risk", body: "Define the failure behavior.", ...location }],
    });
    expect(decode(output({})).findings).toHaveLength(1);
    for (const location of [
      { path: "../secret" },
      { path: "/etc/passwd" },
      { path: "C:/secret" },
      { startLine: 1 },
      { path: "a.ts", endLine: 2 },
      { path: "a.ts", startLine: 0 },
      { path: "a.ts", startLine: 4, endLine: 2 },
    ])
      expect(() => decode(output(location))).toThrow();
  });
});
