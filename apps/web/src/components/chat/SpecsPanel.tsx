import { useState, useDeferredValue } from "react";
import { useGT } from "gt-react";
import { ChevronDown, ChevronRight, FileText, ListTree, RefreshCw, X } from "lucide-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectSpecGraphNode } from "@t3tools/contracts/project";
import { specWorkspaceRoots, specRelationships } from "@t3tools/client-runtime/spec-graph";
import { filesystemEnvironment } from "~/state/filesystem";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "~/components/ui/select";
import { Input } from "~/components/ui/input";
import { Checkbox } from "~/components/ui/checkbox";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { buildSpecTree, type SpecTreeNode } from "./specGraph";
import { ThreadPanelCard } from "./ThreadPanelCard";

export function SpecsPanel({
  projectId,
  worktreePath,
  ...props
}: {
  readonly projectId?: ProjectId | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly onOpenFile: (path: string, line?: number, workspaceRoot?: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [chosenRoot, setChosenRoot] = useState<string | null>(null);
  const folders = useEnvironmentQuery(
    projectId && !worktreePath
      ? filesystemEnvironment.listFolders({
          environmentId: props.environmentId,
          input: { projectId },
        })
      : null,
  );
  const task = useEnvironmentQuery(
    worktreePath
      ? filesystemEnvironment.taskFolder({
          environmentId: props.environmentId,
          input: { worktreePath },
        })
      : null,
  );
  const roots = specWorkspaceRoots({
    cwd: props.cwd,
    worktreePath,
    taskFolder: task.data?.taskFolder,
    folders: folders.data?.folders,
  });
  const root = chosenRoot && roots.includes(chosenRoot) ? chosenRoot : roots[0]!;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {roots.length > 1 ? (
        <div className="border-b p-2">
          <Select value={root} onValueChange={setChosenRoot}>
            <SelectTrigger size="compact" aria-label={gt`Spec directory`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {roots.map((path) => (
                <SelectItem key={path} value={path}>
                  {path}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <SpecsPanelContent
        key={`${props.environmentId}:${root}`}
        {...props}
        cwd={root}
        onOpenFile={(path, line) => props.onOpenFile(path, line, root)}
      />
    </div>
  );
}

function SpecsPanelContent({
  environmentId,
  cwd,
  onOpenFile,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly onOpenFile: (path: string, line?: number, workspaceRoot?: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const status = useEnvironmentQuery(
    projectEnvironment.specStatus({ environmentId, input: { cwd } }),
  );
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [diagnosticCursor, setDiagnosticCursor] = useState<string | undefined>();
  const [searchCursor, setSearchCursor] = useState<string | undefined>();
  const searchText = useDeferredValue(search.trim().slice(0, 512));
  const query = useEnvironmentQuery(
    projectEnvironment.specGraph({ environmentId, input: { cwd, refresh: true } }),
  );
  const nodes = (query.data?.nodes ?? []) as ReadonlyArray<ProjectSpecGraphNode>;
  const filtered = search.trim()
    ? nodes.filter((node) =>
        `${node.id} ${node.title} ${node.path} ${(node.tags ?? []).join(" ")}`
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
      )
    : nodes;
  const tree = buildSpecTree(filtered, includeCompleted);
  const selected = nodes.find((node) => node.id === selectedId);
  const diagnostics = useEnvironmentQuery(
    showDiagnostics
      ? projectEnvironment.specValidate({
          environmentId,
          input: { cwd, ...(diagnosticCursor ? { cursor: diagnosticCursor } : {}) },
        })
      : null,
  );
  const results = useEnvironmentQuery(
    searchText
      ? projectEnvironment.specSearch({
          environmentId,
          input: {
            cwd,
            queries: [searchText],
            includeCompleted,
            ...(searchCursor ? { cursor: searchCursor } : {}),
          },
        })
      : null,
  );
  const refresh = () => {
    setSearchCursor(undefined);
    setDiagnosticCursor(undefined);
    query.refresh();
    if (showDiagnostics) diagnostics.refresh();
    if (searchText) results.refresh();
  };
  const relationships = selected ? specRelationships(nodes, selected) : [];

  return (
    <section className="flex w-full min-w-0 min-h-0 flex-1 flex-col" aria-label={gt`Specs`}>
      <ThreadPanelCard className="flex-1" data-thread-specs-card>
        <header className="flex h-10 w-full min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b px-2 text-sm font-medium">
          <ListTree className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{gt`Specs`}</span>
          <span className="text-xs text-muted-foreground" role="status">
            {status.error
              ? gt`Status unavailable`
              : status.isPending
                ? gt`Checking…`
                : status.data?.enabled
                  ? gt`Enabled`
                  : gt`Disabled`}
          </span>
          <Button variant="ghost" size="icon-xs" aria-label={gt`Refresh specs`} onClick={refresh}>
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
        <div className="flex shrink-0 flex-col gap-2 border-b p-2">
          <Input
            aria-label={gt`Search specs`}
            placeholder={gt`Search specs`}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setSearchCursor(undefined);
            }}
          />
          <div className="flex items-center justify-between gap-2 text-xs">
            <label className="flex items-center gap-2">
              <Checkbox
                checked={includeCompleted}
                onCheckedChange={(value) => {
                  setIncludeCompleted(value);
                  setSearchCursor(undefined);
                }}
              />
              {gt`Include completed tasks`}
            </label>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setShowDiagnostics((value) => !value)}
            >{gt`Validate specs`}</Button>
          </div>
        </div>
        {showDiagnostics ? (
          <div className="max-h-44 shrink-0 overflow-auto border-b p-2 text-xs">
            {diagnostics.error ? (
              <p role="alert">{diagnostics.error}</p>
            ) : diagnostics.data ? (
              <>
                <p>
                  {diagnostics.data.complete
                    ? gt`Spec validation results`
                    : gt`Spec scan is incomplete.`}
                </p>
                {diagnostics.data.diagnostics.map((item) => (
                  <div
                    key={`${item.code}:${item.paths.join(":")}:${item.ids.join(":")}`}
                    className="py-1"
                  >
                    <p>
                      {item.code}: {item.message}
                    </p>
                    {item.paths.map((path) => (
                      <Button key={path} variant="link" size="xs" onClick={() => onOpenFile(path)}>
                        {path}
                      </Button>
                    ))}
                  </div>
                ))}
                {diagnostics.data.nextCursor ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => setDiagnosticCursor(diagnostics.data!.nextCursor!)}
                  >{gt`Next`}</Button>
                ) : null}
              </>
            ) : (
              <p>{gt`Loading specs…`}</p>
            )}
          </div>
        ) : null}
        {selected ? (
          <div className="max-h-52 shrink-0 overflow-auto border-b p-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="truncate font-medium">{selected.title}</span>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => onOpenFile(selected.path)}
              >{gt`Open file`}</Button>
            </div>
            <p className="text-muted-foreground">
              {selected.id} · {selected.type} {selected.status}
            </p>
            {relationships.map((relation) => {
              const target = nodes.find((node) => node.id === relation.id);
              return (
                <div
                  key={`${relation.incoming}:${relation.kind}:${relation.id}`}
                  className="flex items-center gap-2"
                >
                  <span>
                    {relation.incoming ? "←" : "→"} {relation.kind}
                  </span>
                  {target ? (
                    <Button variant="link" size="xs" onClick={() => setSelectedId(target.id)}>
                      {target.title}
                    </Button>
                  ) : (
                    <span>
                      {relation.id} · {gt`Target not found`}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
        <ScrollArea className="w-full min-w-0 min-h-0 flex-1">
          {query.isPending && query.data === null ? (
            <p className="p-3 text-xs text-muted-foreground">{gt`Loading specs…`}</p>
          ) : query.error && query.data === null ? (
            <div role="alert" className="flex items-center gap-2 p-3 text-xs text-destructive">
              <span className="min-w-0 flex-1">{query.error}</span>
              <Button variant="ghost" size="xs" onClick={refresh}>
                {gt`Retry`}
              </Button>
            </div>
          ) : searchText && results.data?.hits ? (
            <div className="flex flex-col gap-2 p-2 text-xs">
              {results.data.hits.map((hit) => (
                <button
                  key={`${hit.path}:${hit.line}`}
                  type="button"
                  className="rounded-sm p-2 text-left hover:bg-accent"
                  onClick={() => onOpenFile(hit.path, hit.line)}
                >
                  <span className="block font-medium">
                    {hit.title} · {hit.heading}
                  </span>
                  <span className="block text-muted-foreground">
                    {hit.path}:{hit.line}
                  </span>
                  <span>{hit.snippet}</span>
                </button>
              ))}
              {results.data.hits.length === 0 ? <p>{gt`No matching spec sections.`}</p> : null}
              {results.data.nextCursor ? (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setSearchCursor(results.data!.nextCursor!)}
                >{gt`Next`}</Button>
              ) : null}
            </div>
          ) : nodes.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-xs text-muted-foreground">
              <FileText className="size-5 opacity-60" aria-hidden />
              <p>{gt`No specs found in this project.`}</p>
            </div>
          ) : (
            <ul
              role="tree"
              aria-label={gt`Project spec graph`}
              className="flex min-w-0 flex-col py-1"
            >
              {tree.map((item) => (
                <SpecTreeRow
                  key={item.node.path}
                  item={item}
                  depth={0}
                  onOpenFile={(path) => {
                    setSelectedId(nodes.find((node) => node.path === path)?.id ?? null);
                  }}
                />
              ))}
            </ul>
          )}
          {results.error ? (
            <p role="alert" className="p-2 text-xs text-muted-foreground">
              {results.error}
            </p>
          ) : null}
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
