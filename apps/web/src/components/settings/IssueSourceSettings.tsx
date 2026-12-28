import { useAtomValue } from "@effect/atom-react";
import type { SourceControlDefinition } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

export function IssueSourceSettings({
  environmentId,
  kind,
  sources,
}: {
  environmentId: EnvironmentId;
  kind: SourceControlDefinition["kind"];
  sources: NonNullable<SourceControlDefinition["issueSources"]>;
}) {
  const gt = useGT();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const saved = useEnvironmentSettings(environmentId, (settings) =>
    sources.read(settings.sourceControlHosts[kind]),
  );
  const writable = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings, { label: "save issue sources" });
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const project = projects.find((item) => item.id === selected) ?? projects[0];
  if (!project)
    return (
      <p className="text-muted-foreground text-xs">
        <T>No projects</T>
      </p>
    );
  const id = project.id;
  const previous = (saved[id] ?? []).join("\n");
  const text = drafts[id] ?? previous;
  const urls = new Map<string, string>();
  const invalid = text.split(/\r?\n/).some((line) => {
    if (!line.trim()) return false;
    const source = sources.parse(line);
    if (!source) return true;
    urls.set(source.url.toLowerCase(), source.url);
    return false;
  });
  const save = async () => {
    const issueSources = { ...saved };
    if (urls.size) issueSources[id] = [...urls.values()];
    else delete issueSources[id];
    setSaving(true);
    const result = await update({
      environmentId,
      input: { patch: { sourceControlHosts: { [kind]: { issueSources } } } },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setDrafts((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
  };
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">
          <T>Issue sources</T>
        </span>
        <Select
          value={id}
          onValueChange={(value) => {
            if (value) setSelected(value);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Project`}>
            <SelectValue>{project.title}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end">
            {projects.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.title}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <p className="text-muted-foreground text-xs">
        <T>
          Paste one GitLab Issues URL per line. These sources are read-only. Remove a line to stop
          listing it.
        </T>
      </p>
      <Textarea
        aria-label={gt`Issue sources`}
        aria-invalid={invalid}
        rows={3}
        spellCheck={false}
        placeholder="https://gitlab.example.com/group/project/-/issues"
        value={text}
        disabled={!writable || saving}
        onChange={(event) => setDrafts({ ...drafts, [id]: event.target.value })}
      />
      {invalid && (
        <p role="alert" className="text-xs text-destructive">
          <T>Use a project URL ending in /-/issues without credentials or filters.</T>
        </p>
      )}
      <div className="flex justify-end">
        <Button
          size="sm"
          disabled={invalid || saving || !writable || text === previous}
          onClick={() => void save()}
        >
          <T>Save</T>
        </Button>
      </div>
    </div>
  );
}
