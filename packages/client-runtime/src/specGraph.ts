export interface SpecTreeSource {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly path: string;
  readonly status?: string | undefined;
  readonly parent?: string | undefined;
}
export interface SpecTreeNode<A extends SpecTreeSource = SpecTreeSource> {
  readonly node: A;
  readonly children: readonly SpecTreeNode<A>[];
}

export function buildSpecTree<A extends SpecTreeSource>(
  nodes: readonly A[],
  includeCompleted = false,
): SpecTreeNode<A>[] {
  const active = nodes.filter(
    (node) => includeCompleted || !(node.type === "task-spec" && node.status === "done"),
  );
  const byId = new Map<string, A[]>();
  for (const node of active) byId.set(node.id, [...(byId.get(node.id) ?? []), node]);
  const children = new Map<string, A[]>();
  const roots: A[] = [];
  for (const node of active) {
    const parents = node.parent ? byId.get(node.parent) : undefined;
    if (!parents || parents.length !== 1 || node.parent === node.id) roots.push(node);
    else children.set(parents[0]!.path, [...(children.get(parents[0]!.path) ?? []), node]);
  }
  const sort = (left: A, right: A) =>
    left.title.localeCompare(right.title) || left.path.localeCompare(right.path);
  roots.sort(sort);
  for (const siblings of children.values()) siblings.sort(sort);
  const visited = new Set<string>();
  const build = (node: A): SpecTreeNode<A> => {
    visited.add(node.path);
    return {
      node,
      children: (children.get(node.path) ?? [])
        .filter((child) => !visited.has(child.path))
        .map(build),
    };
  };
  const tree = roots.map(build);
  for (const node of [...active].sort(sort)) if (!visited.has(node.path)) tree.push(build(node));
  return tree;
}
import type { TaskFolder, WorkspaceFolder } from "@t3tools/contracts/workspaceFolders";
import type { ProjectSpecGraphNode } from "@t3tools/contracts/project";

export function specRelationships(
  nodes: readonly ProjectSpecGraphNode[],
  selected: ProjectSpecGraphNode,
) {
  const outgoing = (node: ProjectSpecGraphNode) => [
    ...(node.parent ? [{ id: node.parent, kind: "parent" }] : []),
    ...node.dependsOn.map((id) => ({ id, kind: "depends-on" })),
    ...node.references.map((id) => ({ id, kind: "references" })),
    ...node.implements.map((id) => ({ id, kind: "implements" })),
  ];
  return [
    ...outgoing(selected).map((link) => ({ ...link, incoming: false })),
    ...nodes.flatMap((node) =>
      outgoing(node)
        .filter((link) => link.id === selected.id)
        .map((link) => ({ id: node.id, kind: link.kind, incoming: true })),
    ),
  ];
}

export function specWorkspaceRoots(input: {
  readonly cwd: string;
  readonly worktreePath?: string | null | undefined;
  readonly taskFolder?: TaskFolder | null | undefined;
  readonly folders?: readonly WorkspaceFolder[] | undefined;
}) {
  const normalize = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "");
  const additional = input.worktreePath
    ? (input.taskFolder?.repositories.map((repository) => repository.worktreePath) ?? [])
    : (input.folders?.filter((folder) => folder.state !== "missing").map((folder) => folder.path) ??
      []);
  return [...new Set([input.cwd, ...additional].map(normalize))];
}
