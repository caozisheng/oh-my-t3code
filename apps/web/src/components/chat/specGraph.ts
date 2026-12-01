export interface SpecGraphNode {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly path: string;
  readonly status?: string;
  readonly parent?: string;
}

export interface SpecTreeNode {
  readonly node: SpecGraphNode;
  readonly children: readonly SpecTreeNode[];
}

function frontmatterValue(source: string, key: string): string | undefined {
  const match = source.match(new RegExp(`^${key}:\\s*(.*?)\\s*$`, "mu"));
  const value = match?.[1]?.trim();
  if (!value) return undefined;
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function parseSpecGraphNode(path: string, contents: string): SpecGraphNode | null {
  const normalized = contents.startsWith("\uFEFF") ? contents.slice(1) : contents;
  const lines = normalized.split(/\r?\n/u);
  if (lines[0]?.trim() !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;
  const frontmatter = lines.slice(1, end).join("\n");
  const id = frontmatterValue(frontmatter, "id");
  const type = frontmatterValue(frontmatter, "type");
  if (!id || !type) return null;
  const title = frontmatterValue(frontmatter, "title") ?? id;
  const status = frontmatterValue(frontmatter, "status");
  const parent = frontmatterValue(frontmatter, "parent");
  return {
    id,
    type,
    title,
    path,
    ...(status ? { status } : {}),
    ...(parent ? { parent } : {}),
  };
}

export function buildSpecTree(nodes: readonly SpecGraphNode[]): SpecTreeNode[] {
  const active = nodes.filter((node) => !(node.type === "task-spec" && node.status === "done"));
  const byId = new Map(active.map((node) => [node.id, node]));
  const children = new Map<string, SpecGraphNode[]>();
  const roots: SpecGraphNode[] = [];
  for (const node of active) {
    if (!node.parent || node.parent === node.id || !byId.has(node.parent)) {
      roots.push(node);
      continue;
    }
    const siblings = children.get(node.parent);
    if (siblings) siblings.push(node);
    else children.set(node.parent, [node]);
  }
  const sort = (left: SpecGraphNode, right: SpecGraphNode) => left.title.localeCompare(right.title);
  roots.sort(sort);
  for (const siblings of children.values()) siblings.sort(sort);
  const visited = new Set<string>();
  const build = (node: SpecGraphNode): SpecTreeNode => {
    visited.add(node.id);
    return {
      node,
      children: (children.get(node.id) ?? []).filter((child) => !visited.has(child.id)).map(build),
    };
  };
  return roots.map(build);
}
