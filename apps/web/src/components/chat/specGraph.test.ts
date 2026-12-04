import { describe, expect, it } from "vite-plus/test";
import { buildSpecTree } from "./specGraph";
import { specWorkspaceRoots } from "@t3tools/client-runtime/spec-graph";

describe("spec graph", () => {
  it("keeps cyclic nodes visible and can include completed task specs", () => {
    const nodes = [
      { id: "a", type: "module-design", title: "A", path: "a.md", parent: "b" },
      { id: "b", type: "module-design", title: "B", path: "b.md", parent: "a" },
      { id: "done", type: "task-spec", title: "Done", path: "done.md", status: "done" },
    ];
    expect(buildSpecTree(nodes).length).toBeGreaterThan(0);
    expect(buildSpecTree(nodes, true).some((item) => item.node.id === "done")).toBe(true);
  });
  it("builds the parent tree from server metadata", () => {
    const root = { id: "app", type: "goal-and-requirements", title: "App", path: "SPEC.md" };
    const child = {
      id: "source",
      type: "module-design",
      title: "Source",
      path: "src/SPEC.md",
      parent: "app",
    };
    expect(buildSpecTree([child!, root!])).toEqual([
      { node: root, children: [{ node: child, children: [] }] },
    ]);
  });

  it("keeps visible children of hidden completed tasks", () => {
    const done = {
      id: "old",
      type: "task-spec",
      title: "Old",
      status: "done",
      path: "tasks/old.md",
    };
    const child = {
      id: "active",
      type: "task-spec",
      title: "Active",
      parent: "old",
      path: "tasks/active.md",
    };
    expect(buildSpecTree([done, child])).toEqual([{ node: child, children: [] }]);
  });
  it("does not expose the project's shared checkout to a single worktree", () => {
    const folders = [{ path: "/shared/repo", name: "Repo", state: "git" as const }];
    expect(specWorkspaceRoots({ cwd: "/wt", worktreePath: "/wt", folders })).toEqual(["/wt"]);
    expect(specWorkspaceRoots({ cwd: "/project", folders })).toEqual(["/project", "/shared/repo"]);
  });
});
