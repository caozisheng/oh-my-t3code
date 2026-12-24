import { useState, useDeferredValue } from "react";
import { View } from "react-native";
import { useGT } from "gt-react-native";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  buildSpecTree,
  specWorkspaceRoots,
  specRelationships,
  type SpecTreeNode,
} from "@t3tools/client-runtime/spec-graph";
import { joinPath } from "@t3tools/shared/fileLinks";
import { filesystemEnvironment } from "../../state/filesystem";
import { Menu } from "../../components/ui/Menu";
import { AppBar } from "../../components/ui/AppBar";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListRow } from "../../components/ui/ListRow";
import { SheetPane } from "../../components/ui/SheetPane";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";

export function ThreadSpecsPane({
  projectId,
  worktreePath,
  ...props
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  worktreePath: string | null;
  cwd: string;
  onOpenFile: (path: string) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const [chosenRoot, setChosenRoot] = useState<string | null>(null);
  const folders = useEnvironmentQuery(
    !worktreePath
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
    <View className="min-h-0 flex-1">
      {roots.length > 1 ? (
        <Menu
          actions={roots.map((path) => ({
            id: path,
            title: path,
            state: path === root ? "on" : "off",
          }))}
          onPressAction={({ nativeEvent }) => setChosenRoot(nativeEvent.event)}
        >
          <Button size="compact" label={gt`Spec directory`} onPress={() => {}} />
        </Menu>
      ) : null}
      <ThreadSpecsContent
        key={`${props.environmentId}:${root}`}
        {...props}
        cwd={root}
        onOpenFile={(path) => props.onOpenFile(joinPath(root, path, "/"))}
      />
    </View>
  );
}

function ThreadSpecsContent({
  environmentId,
  cwd,
  onOpenFile,
  onClose,
}: {
  environmentId: EnvironmentId;
  cwd: string;
  onOpenFile: (path: string) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const status = useEnvironmentQuery(
    projectEnvironment.specStatus({ environmentId, input: { cwd } }),
  );
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [diagnosticCursor, setDiagnosticCursor] = useState<string | undefined>();
  const [searchCursor, setSearchCursor] = useState<string | undefined>();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const query = useEnvironmentQuery(
    projectEnvironment.specGraph({ environmentId, input: { cwd, refresh: true } }),
  );
  const diagnostics = useEnvironmentQuery(
    showDiagnostics
      ? projectEnvironment.specValidate({
          environmentId,
          input: { cwd, ...(diagnosticCursor ? { cursor: diagnosticCursor } : {}) },
        })
      : null,
  );
  const searchText = useDeferredValue(search.trim().slice(0, 512));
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
  const nodes = query.data?.nodes ?? [];
  const selected = nodes.find((node) => node.id === selectedId);
  const filtered = search.trim()
    ? nodes.filter((node) =>
        `${node.id} ${node.title} ${node.path}`.toLowerCase().includes(search.trim().toLowerCase()),
      )
    : nodes;
  const tree = buildSpecTree(filtered, includeCompleted);
  const rows: { item: SpecTreeNode; depth: number }[] = [];
  const append = (items: readonly SpecTreeNode[], depth: number) => {
    for (const item of items) {
      rows.push({ item, depth });
      append(item.children, depth + 1);
    }
  };
  append(tree, 0);
  const links = selected ? specRelationships(nodes, selected) : [];
  return (
    <SheetPane surface="screen">
      <AppBar
        title={gt`Specs`}
        onBack={onClose}
        refresh={{ accessibilityLabel: gt`Refresh specs`, onPress: refresh }}
      />
      <ScreenContent insetHorizontal>
        <NativeScrollView contentContainerClassName="gap-3 pb-6">
          <AppText>
            {status.error
              ? gt`Status unavailable`
              : status.isPending
                ? gt`Checking…`
                : status.data?.enabled
                  ? gt`Enabled`
                  : gt`Disabled`}
          </AppText>
          <AppTextInput
            accessibilityLabel={gt`Search specs`}
            placeholder={gt`Search specs`}
            value={search}
            onChangeText={(value) => {
              setSearch(value);
              setSearchCursor(undefined);
            }}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              label={includeCompleted ? gt`Hide completed tasks` : gt`Include completed tasks`}
              onPress={() => {
                setIncludeCompleted((value) => !value);
                setSearchCursor(undefined);
              }}
            />
            <Button
              size="compact"
              label={gt`Validate specs`}
              onPress={() => setShowDiagnostics((value) => !value)}
            />
          </View>
          {query.error ? <AppText accessibilityRole="alert">{query.error}</AppText> : null}
          {query.isPending && query.data === null ? <AppText>{gt`Loading specs…`}</AppText> : null}
          {query.data?.truncated ? <AppText>{gt`Spec graph is truncated.`}</AppText> : null}
          {showDiagnostics ? (
            <View className="gap-2">
              {diagnostics.error ? <AppText>{diagnostics.error}</AppText> : null}
              {diagnostics.data ? (
                <>
                  <AppText>
                    {diagnostics.data.complete
                      ? gt`Spec validation results`
                      : gt`Spec scan is incomplete.`}
                  </AppText>
                  {diagnostics.data.diagnostics.map((item) => (
                    <View key={`${item.code}:${item.paths.join(":")}:${item.ids.join(":")}`}>
                      <AppText>
                        {item.code}: {item.message}
                      </AppText>
                      {item.paths.map((path) => (
                        <Button
                          key={path}
                          size="compact"
                          label={path}
                          onPress={() => onOpenFile(path)}
                        />
                      ))}
                    </View>
                  ))}
                  {diagnostics.data.nextCursor ? (
                    <Button
                      label={gt`Next`}
                      onPress={() => setDiagnosticCursor(diagnostics.data!.nextCursor!)}
                    />
                  ) : null}
                </>
              ) : null}
            </View>
          ) : null}
          {selected ? (
            <View className="gap-2">
              <AppText>{selected.title}</AppText>
              <AppText>
                {selected.id} · {selected.type} {selected.status}
              </AppText>
              <Button label={gt`Open file`} onPress={() => onOpenFile(selected.path)} />
              {links.map((link) => {
                const target = nodes.find((node) => node.id === link.id);
                return target ? (
                  <ListRow
                    key={`${link.incoming}:${link.kind}:${link.id}`}
                    label={target.title}
                    description={(link.incoming ? "← " : "→ ") + link.kind}
                    onPress={() => setSelectedId(target.id)}
                  />
                ) : (
                  <AppText key={`${link.incoming}:${link.kind}:${link.id}`}>
                    {link.id} · {gt`Target not found`}
                  </AppText>
                );
              })}
            </View>
          ) : null}
          {results.error ? <AppText accessibilityRole="alert">{results.error}</AppText> : null}
          {searchText && results.data?.hits.length === 0 ? (
            <AppText>{gt`No matching spec sections.`}</AppText>
          ) : null}
          {searchText && results.data?.hits
            ? results.data.hits.map((hit) => (
                <ListRow
                  key={hit.path + ":" + hit.line}
                  label={hit.title + " · " + hit.heading}
                  description={hit.snippet}
                  detail={hit.path + ":" + hit.line}
                  onPress={() => onOpenFile(hit.path)}
                />
              ))
            : rows.map(({ item, depth }) => (
                <View key={item.node.path} style={{ paddingLeft: Math.min(depth, 12) * 12 }}>
                  <ListRow
                    label={item.node.title}
                    description={`${item.node.type} · ${item.node.path}`}
                    onPress={() => setSelectedId(item.node.id)}
                  />
                </View>
              ))}
          {searchText && results.data?.nextCursor ? (
            <Button label={gt`Next`} onPress={() => setSearchCursor(results.data!.nextCursor!)} />
          ) : null}
          {!searchText && !query.isPending && !query.error && rows.length === 0 ? (
            <AppText>{gt`No specs found in this project.`}</AppText>
          ) : null}
        </NativeScrollView>
      </ScreenContent>
    </SheetPane>
  );
}
