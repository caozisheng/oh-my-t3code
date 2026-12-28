import { useAtomValue } from "@effect/atom-react";
import type { SourceControlDefinition } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { BookMarkedIcon, ChevronRightIcon, FolderIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

type Sources = NonNullable<SourceControlDefinition["issueSources"]>;
type Source = NonNullable<ReturnType<Sources["parse"]>>;

function Repository({ source }: { source: Source }) {
  const name = source.scope.lastIndexOf("/") + 1;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <BookMarkedIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <div dir="ltr" className="break-all text-sm">
          <span className="text-muted-foreground">{source.scope.slice(0, name)}</span>
          <span className="font-medium">{source.scope.slice(name)}</span>
        </div>
        <div dir="ltr" className="truncate text-xs text-muted-foreground">
          {new URL(source.origin).host}
        </div>
      </div>
    </div>
  );
}

export function IssueSourceSettings({
  environmentId,
  kind,
  sources,
}: {
  environmentId: EnvironmentId;
  kind: SourceControlDefinition["kind"];
  sources: Sources;
}) {
  const gt = useGT();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const saved = useEnvironmentSettings(environmentId, (settings) =>
    sources.read(settings.sourceControlHosts[kind]),
  );
  const writable = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings, { label: "save issue sources" });
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState<ProjectId | null>(null);
  const [removing, setRemoving] = useState<{ id: ProjectId; url: string } | null>(null);
  const [text, setText] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<ProjectId>>(new Set());
  const groups = projects.flatMap((project) => {
    const entries = (saved[project.id] ?? []).flatMap((raw) => sources.parse(raw) ?? []);
    return entries.length ? [{ project, entries }] : [];
  });
  const selected = projects.find((project) => project.id === adding);
  const existing = selected ? (saved[selected.id] ?? []) : [];
  const pending = new Map<string, Source>();
  const invalid = text.split(/\r?\n/).some((line) => {
    if (!line.trim()) return false;
    const source = sources.parse(line);
    if (!source) return true;
    const key = source.url.toLowerCase();
    if (!existing.some((url) => url.toLowerCase() === key)) pending.set(key, source);
    return false;
  });
  const save = async (id: ProjectId, urls: ReadonlyArray<string>) => {
    const issueSources = { ...saved };
    if (urls.length) issueSources[id] = urls;
    else delete issueSources[id];
    setSaving(true);
    const result = await update({
      environmentId,
      input: { patch: { sourceControlHosts: { [kind]: { issueSources } } } },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setAdding(null);
      setRemoving(null);
      setCollapsed((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      setText("");
    }
  };
  function open(id: ProjectId) {
    setRemoving(null);
    setAdding(id);
  }
  return (
    <div className="grid min-w-0 gap-3 border-t pt-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium">
            <T>Issue sources</T>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            <T>View and dispatch issues from additional repositories. Access is read-only.</T>
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!writable || !projects.length || saving}
          onClick={() => {
            if (projects[0]) open(projects[0].id);
          }}
        >
          <PlusIcon className="size-3.5" />
          <T>Add source</T>
        </Button>
      </div>
      {groups.length > 0 && (
        <div className="divide-y overflow-hidden rounded-lg border">
          {groups.map(({ project, entries }) => {
            const hidden = collapsed.has(project.id);
            return (
              <div key={project.id}>
                <div className="flex items-center gap-2 bg-muted/40 px-3 py-1.5">
                  <button
                    type="button"
                    aria-expanded={!hidden}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium"
                    onClick={() =>
                      setCollapsed((current) => {
                        const next = new Set(current);
                        if (hidden) next.delete(project.id);
                        else next.add(project.id);
                        return next;
                      })
                    }
                  >
                    <ChevronRightIcon
                      className={
                        hidden
                          ? "size-3.5 text-muted-foreground"
                          : "size-3.5 rotate-90 text-muted-foreground"
                      }
                    />
                    <FolderIcon className="size-4 text-muted-foreground" />
                    <span className="truncate">{project.title}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {entries.length}
                    </span>
                  </button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Add source` + " ? " + project.title}
                    disabled={!writable || saving}
                    onClick={() => open(project.id)}
                  >
                    <PlusIcon />
                  </Button>
                </div>
                {!hidden && (
                  <div className="max-h-72 divide-y overflow-y-auto pl-8">
                    {entries.map((source) => (
                      <div key={source.url} className="flex flex-wrap items-center gap-2 py-2 pr-3">
                        <Repository source={source} />
                        {removing?.id === project.id && removing.url === source.url ? (
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="xs"
                              disabled={saving}
                              onClick={() => setRemoving(null)}
                            >
                              <T>Cancel</T>
                            </Button>
                            <Button
                              variant="destructive"
                              size="xs"
                              disabled={saving || !writable}
                              onClick={() =>
                                void save(
                                  project.id,
                                  entries
                                    .filter((entry) => entry.url !== source.url)
                                    .map((entry) => entry.url),
                                )
                              }
                            >
                              <T>Remove</T>
                            </Button>
                          </div>
                        ) : (
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Remove` + " ? " + project.title + " ? " + source.scope}
                            disabled={!writable || saving}
                            onClick={() => setRemoving({ id: project.id, url: source.url })}
                          >
                            <XIcon />
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open && !saving) {
            setAdding(null);
            setText("");
          }
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Add source</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <div className="text-sm font-medium">
                  <T>Project</T>
                </div>
                <Select value={adding} disabled={saving} onValueChange={setAdding}>
                  <SelectTrigger aria-label={gt`Project`}>
                    <SelectValue>{selected?.title}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start">
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <label className="grid gap-1.5">
                <span className="text-sm font-medium">
                  <T>GitLab Issues URL</T>
                </span>
                <Textarea
                  aria-label={gt`GitLab Issues URL`}
                  aria-invalid={invalid}
                  rows={1}
                  onPaste={(event) => {
                    const input = event.currentTarget;
                    const clipboard = event.clipboardData.getData("text");
                    if (
                      !clipboard.includes("\n") ||
                      input.selectionStart !== 0 ||
                      input.selectionEnd !== text.length
                    )
                      return;
                    const unique = new Map<string, string>();
                    for (const line of clipboard.split(/\r?\n/)) {
                      if (!line.trim()) continue;
                      const source = sources.parse(line);
                      if (!source) return;
                      unique.set(source.url.toLowerCase(), source.url);
                    }
                    event.preventDefault();
                    setText([...unique.values()].join("\n"));
                  }}
                  spellCheck={false}
                  placeholder="https://gitlab.example.com/group/project/-/issues"
                  value={text}
                  disabled={saving}
                  onChange={(event) => setText(event.target.value)}
                />
                <span className="text-xs text-muted-foreground">
                  <T>One URL per line. Duplicates are skipped.</T>
                </span>
              </label>
              {invalid ? (
                <p role="alert" className="text-xs text-destructive">
                  <T>Use a project URL ending in /-/issues without credentials or filters.</T>
                </p>
              ) : pending.size > 1 ? (
                <div className="max-h-44 divide-y overflow-y-auto rounded-lg border px-3">
                  {[...pending.values()].map((source) => (
                    <div className="py-2" key={source.url}>
                      <Repository source={source} />
                    </div>
                  ))}
                </div>
              ) : pending.size === 0 && text.trim() ? (
                <p role="status" className="text-xs text-muted-foreground">
                  <T>Already added</T>
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => {
                setAdding(null);
                setText("");
              }}
            >
              <T>Cancel</T>
            </Button>
            <Button
              disabled={saving || !writable || invalid || pending.size === 0}
              onClick={() => {
                if (selected)
                  void save(selected.id, [
                    ...existing,
                    ...[...pending.values()].map((source) => source.url),
                  ]);
              }}
            >
              <T>Add</T>
              {pending.size > 1 ? " (" + pending.size + ")" : null}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
