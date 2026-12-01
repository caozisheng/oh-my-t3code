import { describe, expect, it } from "vite-plus/test";
import { buildSpecTree, parseSpecGraphNode } from "./specGraph";

describe("spec graph", () => {
  it("parses Thinkrail frontmatter and builds the parent tree", () => {
    const root = parseSpecGraphNode(
      "SPEC.md",
      "---\nid: app\ntype: goal-and-requirements\ntitle: App\n---\nBody",
    );
    const child = parseSpecGraphNode(
      "src/SPEC.md",
      "---\nid: source\ntype: module-design\ntitle: Source\nparent: app\n---",
    );
    expect(root).not.toBeNull();
    expect(child).not.toBeNull();
    expect(buildSpecTree([child!, root!])).toEqual([
      { node: root, children: [{ node: child, children: [] }] },
    ]);
  });

  it("ignores non-spec markdown and completed task specs", () => {
    expect(parseSpecGraphNode("notes.md", "# notes\ntext")).toBeNull();
    const done = parseSpecGraphNode(
      "tasks/old.md",
      "---\nid: old\ntype: task-spec\ntitle: Old\nstatus: done\n---",
    );
    expect(buildSpecTree([done!])).toEqual([]);
  });
});
