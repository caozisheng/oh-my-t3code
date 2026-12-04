import { describe, expect, it } from "vite-plus/test";
import { buildGraph } from "./model/graph.ts";
import { parseFile, updateFrontmatterText } from "./model/parse.ts";
import { graphSlice } from "./model/query.ts";
import { validateGraph } from "./model/validate.ts";
import { indexSections, searchSpecs } from "./model/search.ts";

const entry = (path: string, content: string) => {
  const { frontmatter } = parseFile(content);
  if (!frontmatter) throw new Error("Invalid fixture");
  return { path, content, frontmatter };
};

describe("spec model", () => {
  it("keeps duplicate identities ambiguous and reports cycles and missing links", () => {
    const entries = [
      entry("a.md", "---\nid: a\ntype: module-design\nparent: b\n---\n"),
      entry("b.md", "---\nid: b\ntype: module-design\nparent: a\nreferences: [missing]\n---\n"),
      entry("x.md", "---\nid: duplicate\ntype: module-design\n---\n"),
      entry("y.md", "---\nid: duplicate\ntype: module-design\n---\n"),
    ];
    const graph = buildGraph(entries);
    expect(graph.nodes.has("duplicate")).toBe(false);
    const report = validateGraph(graph);
    expect(report.duplicateIds).toEqual([{ id: "duplicate", paths: ["x.md", "y.md"] }]);
    expect(report.parentCycles).toEqual([{ ids: ["a", "b"] }]);
    expect(report.danglingLinks).toEqual([
      { from: "b", fromPath: "b.md", kind: "references", target: "missing" },
    ]);
    expect(graphSlice(graph, { root: "a", direction: "subtree", depth: 5 }).nodes).toHaveLength(2);
  });

  it("preserves BOM, comments, unknown YAML and every body byte when changing frontmatter", () => {
    const body = "# Design\r\nMixed\n```yaml\nid: body\n```\r\n";
    const contents =
      "\uFEFF---\r\nid: sample # identity\r\ntype: module-design\r\ntitle: Before\r\ncustom:\r\n  nested: yes\r\n---\r\n" +
      body;
    const result = updateFrontmatterText(contents, { set: { title: "After" } });
    expect(result).not.toHaveProperty("error");
    if ("error" in result) throw new Error(result.error);
    expect(result.content.startsWith("\uFEFF---\r\n")).toBe(true);
    expect(result.content.endsWith(body)).toBe(true);
    expect(result.content).toContain("# identity");
    expect(result.content).toContain("  nested: yes");
    expect(parseFile(result.content).frontmatter?.title).toBe("After");
    expect(updateFrontmatterText(contents, { set: { id: "renamed" } })).toHaveProperty("error");
  });

  it("ranks governing sections with file lines and excludes finished tasks", () => {
    const entries = [
      entry(
        "retry.md",
        "---\nid: retry\ntype: module-design\ntitle: Retry policy\n---\n# Policy\n## Retry limits\nRetry requests at most three times.\n",
      ),
      entry(
        "old.md",
        "---\nid: old\ntype: task-spec\nstatus: done\ntitle: Retry limits\n---\n# Retry limits\nRetry requests at most three times.\n",
      ),
    ];
    const results = searchSpecs(indexSections(entries), ["retry limits"]);
    expect(results.hits.length).toBeGreaterThan(0);
    expect(results.hits[0]).toMatchObject({ path: "retry.md" });
    expect(results.hits.every((hit) => hit.path !== "old.md")).toBe(true);
  });

  it("includes retired specs only when explicitly requested", () => {
    const retired = entry(
      "done.md",
      "---\nid: done\ntype: task-spec\nstatus: done\ntitle: Retired policy\n---\n## Retry\nRetry failures three times.\n",
    );
    expect(searchSpecs(indexSections([retired]), "retry").hits).toEqual([]);
    expect(
      searchSpecs(indexSections([retired]), "retry", { includeCompleted: true }).hits,
    ).toHaveLength(1);
  });

  it("does not rewrite YAML for empty or semantically unchanged edits", () => {
    const source =
      "---\nid: sample\ntype: module-design\ntitle: Same\ntags:\n  - alpha # keep\n---\nBody\r\n";
    expect(updateFrontmatterText(source, {})).toEqual({ content: source });
    expect(
      updateFrontmatterText(source, {
        set: { title: "Same" },
        remove: ["absent"],
        addList: { tags: ["alpha"] },
        removeList: { tags: ["absent"] },
      }),
    ).toEqual({ content: source });
  });
  it("normalizes quoted identity and parent whitespace without accepting blank identities", () => {
    const graph = buildGraph([
      entry("a.md", '---\nid: " A "\ntype: " module-design "\nparent: " B "\n---\n'),
    ]);
    expect(graph.nodes.has("A")).toBe(true);
    expect(graph.forward.parent.get("A")).toEqual(["B"]);
    const blank = buildGraph([entry("blank.md", '---\nid: "   "\ntype: module-design\n---\n')]);
    expect(blank.nodes.size).toBe(0);
  });
});
