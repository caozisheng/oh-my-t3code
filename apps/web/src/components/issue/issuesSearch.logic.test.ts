import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { issueImportTargets, issueListTargets } from "./issuesSearch.logic";

describe("issueListTargets", () => {
  it("leaves hidden projects out and skips an environment with every project hidden", () => {
    const laptop = EnvironmentId.make("laptop");
    const vps = EnvironmentId.make("vps");
    const environments = [
      { environmentId: laptop, connection: { phase: "connected" } },
      { environmentId: vps, connection: { phase: "connected" } },
    ] as const;
    const projects = [
      { environmentId: laptop, id: ProjectId.make("web") },
      { environmentId: laptop, id: ProjectId.make("api") },
      { environmentId: vps, id: ProjectId.make("docs") },
    ];
    const input = { state: "open" } as const;
    const hidden = [
      [laptop, ProjectId.make("api")],
      [laptop, ProjectId.make("removed")],
      [vps, ProjectId.make("docs")],
    ] as const;
    expect(issueListTargets(environments, projects, hidden, input)).toEqual([
      { environmentId: laptop, input: { state: "open", excludeProjectIds: ["api"] } },
    ]);
    // Before the project list loads, the saved choice still leaves its projects out.
    expect(issueListTargets(environments, [], hidden, input)).toEqual([
      { environmentId: laptop, input: { state: "open", excludeProjectIds: ["api", "removed"] } },
      { environmentId: vps, input: { state: "open", excludeProjectIds: ["docs"] } },
    ]);
    expect(issueListTargets(environments, projects, undefined, input)).toEqual([
      { environmentId: laptop, input },
      { environmentId: vps, input },
    ]);
  });

  it("skips sleeping machines in a shared list and restores them on reconnect", () => {
    const laptop = EnvironmentId.make("laptop");
    const server = EnvironmentId.make("server");
    const input = { state: "open", host: "gitlab.example.test" } as const;
    const web = ProjectId.make("web");
    const projects = [{ environmentId: server, id: web }];
    const sleeping = { environmentId: laptop, connection: { phase: "available" } } as const;
    const online = { environmentId: server, connection: { phase: "connected" } } as const;
    const serverTarget = { environmentId: server, input };
    const laptopTarget = { environmentId: laptop, input };
    const both = [laptopTarget, serverTarget];
    for (const phase of ["available", "offline", "reconnecting", "connected", "error"] as const) {
      const environments = [{ environmentId: laptop, connection: { phase } }, online];
      expect(issueListTargets(environments, projects, undefined, input)).toEqual(
        phase === "connected" || phase === "error" ? both : [serverTarget],
      );
    }
    expect(issueListTargets([sleeping, online], projects, [[server, web]], input)).toEqual([
      laptopTarget,
    ]);
  });
});

it("previews a nested GitLab link through a configured source only on the matching host and port", () => {
  const environmentId = EnvironmentId.make("server");
  const source = {
    tracker: IssueTrackerKind.make("gitlab"),
    projectId: ProjectId.make("web"),
    host: "gitlab.example.org:8929",
    scope: "group/web",
  };
  const pages = [
    {
      environmentId,
      scopes: [{ ...source, host: "gitlab.example.org", projectId: ProjectId.make("ssh") }, source],
    },
  ];
  const path = "/dev/bsp_dev/protocol/-/issues/36#note_7";
  expect(issueImportTargets("http://gitlab.example.org:8929" + path, [], pages)).toEqual([
    { environmentId, input: { ...source, scope: "dev/bsp_dev/protocol", key: "36" } },
  ]);
  expect(issueImportTargets("http://other.example.org:8929" + path, [], pages)).toEqual([]);
  expect(issueImportTargets("http://user@gitlab.example.org:8929" + path, [], pages)).toEqual([]);
  expect(
    issueImportTargets("http://gitlab.example.org:8929/dev/bsp_dev/protocol/-/issues", [], pages),
  ).toEqual([]);
});
