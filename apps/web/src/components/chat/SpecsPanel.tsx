import { useEffect, useState } from "react";
import { useGT } from "gt-react";
import { ChevronDown, ChevronRight, FileText, ListTree, RefreshCw, X } from "lucide-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { buildSpecTree, type SpecGraphNode, type SpecTreeNode } from "./specGraph";
import { ThreadPanelCard } from "./ThreadPanelCard";

export function SpecsPanel({
  environmentId,
  cwd,
  onOpenFile,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly onOpenFile: (path: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    projectEnvironment.specGraph({ environmentId, input: { cwd } }),
  );
  const nodes = (query.data?.nodes ?? []) as ReadonlyArray<SpecGraphNode>;
  const tree = buildSpecTree(nodes);
  // A confirmed empty graph closes the surface; transient lookup errors remain visible and retryable.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the right-panel surface after an empty workspace query resolves
  useEffect(() => {
    if (query.data && !query.data.truncated && nodes.length === 0) onClose();
  }, [query.data, nodes.length, onClose]);

  return (
    <section className="flex w-full min-w-0 min-h-0 flex-1 flex-col" aria-label={gt`Specs`}>
      <ThreadPanelCard className="flex-1" data-thread-specs-card>
        <header className="flex h-10 w-full min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b px-2 text-sm font-medium">
          <ListTree className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{gt`Specs`}</span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Refresh specs`}
            onClick={query.refresh}
          >
            <RefreshCw aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Close Specs panel`}
            onClick={onClose}
          >
            <X aria-hidden />
          </Button>
        </header>
        <ScrollArea className="w-full min-w-0 min-h-0 flex-1">
          {query.isPending && query.data === null ? (
            <p className="p-3 text-xs text-muted-foreground">{gt`Loading specs…`}</p>
          ) : query.error && query.data === null ? (
            <div role="alert" className="flex items-center gap-2 p-3 text-xs text-destructive">
              <span className="min-w-0 flex-1">{query.error}</span>
              <Button variant="ghost" size="xs" onClick={query.refresh}>
                {gt`Retry`}
              </Button>
            </div>
          ) : nodes.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-xs text-muted-foreground">
              <FileText className="size-5 opacity-60" aria-hidden />
              <p>{gt`No Thinkrail specs found in this project.`}</p>
            </div>
          ) : (
            <ul
              role="tree"
              aria-label={gt`Project spec graph`}
              className="flex min-w-0 flex-col py-1"
            >
              {tree.map((item) => (
                <SpecTreeRow key={item.node.id} item={item} depth={0} onOpenFile={onOpenFile} />
              ))}
            </ul>
          )}
          {query.data?.truncated ? (
            <p className="px-3 py-2 text-2xs text-muted-foreground">
              {gt`Spec graph is truncated.`}
            </p>
          ) : null}
        </ScrollArea>
      </ThreadPanelCard>
    </section>
  );
}

function SpecTreeRow({
  item,
  depth,
  onOpenFile,
}: {
  readonly item: SpecTreeNode;
  readonly depth: number;
  readonly onOpenFile: (path: string) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(true);
  const hasChildren = item.children.length > 0;
  return (
    <li className="min-w-0" role="treeitem" aria-expanded={hasChildren ? expanded : undefined}>
      <div
        className="flex min-w-0 items-center gap-1 px-2"
        style={{ paddingLeft: `${8 + depth * 14}px` }}
      >
        {hasChildren ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={
              expanded
                ? gt`Collapse ${{ title: item.node.title }}`
                : gt`Expand ${{ title: item.node.title }}`
            }
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <ChevronDown /> : <ChevronRight />}
          </Button>
        ) : (
          <span className="size-6 shrink-0" />
        )}
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              className="flex h-8 min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-sm px-1 text-left text-xs hover:bg-accent"
              onClick={() => onOpenFile(item.node.path)}
            />
          }
          label={`${item.node.title}\n${item.node.id} · ${item.node.type}`}
          side="left"
        >
          <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{item.node.title}</span>
          <span className="max-w-[5.5rem] shrink-0 truncate text-3xs uppercase text-muted-foreground">
            {item.node.type}
          </span>
        </SharedTooltipTrigger>
      </div>
      {hasChildren && expanded ? (
        <ul role="group">
          {item.children.map((child) => (
            <SpecTreeRow
              key={child.node.id}
              item={child}
              depth={depth + 1}
              onOpenFile={onOpenFile}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}
