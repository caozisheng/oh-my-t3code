import { resolveIssueLinkTarget } from "@t3tools/client-runtime/issue-links";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { pullRequestFilterProjects } from "@t3tools/client-runtime/pull-request-project-filter";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  ISSUE_LIST_MAX_EXCLUDED_PROJECTS,
  type IssueListInput,
  type IssueRef,
  type IssueScopeRef,
} from "@t3tools/contracts/issue";
import type { IssueListTarget } from "@t3tools/client-runtime/state/issues";
import { boundIssueFilterText } from "./issueListPreferences";
import type { IssuesSearch } from "./IssuesPage";

// The router reads a bare `key=42` as a number.
const bounded = (value: unknown): string | undefined => {
  const text = typeof value === "number" ? String(value) : value;
  const trimmed = typeof text === "string" ? text.trim() : "";
  return trimmed ? boundIssueFilterText(trimmed) || undefined : undefined;
};

const labels = (raw: unknown): ReadonlyArray<string> | undefined => {
  const names = (Array.isArray(raw) ? raw : [raw]).flatMap((name) => bounded(name) ?? []);
  return names.length === 0 ? undefined : names.slice(0, 20);
};

const projectPairs = (raw: unknown): IssuesSearch["hideProjects"] => {
  const pairs = (Array.isArray(raw) ? raw : []).flatMap((pair) => {
    const environmentId = Array.isArray(pair) ? bounded(pair[0]) : undefined;
    const projectId = Array.isArray(pair) ? bounded(pair[1]) : undefined;
    return environmentId && projectId
      ? [[environmentId as EnvironmentId, projectId as ProjectId] as const]
      : [];
  });
  return pairs.length === 0 ? undefined : pairs.slice(0, ISSUE_LIST_MAX_EXCLUDED_PROJECTS);
};

// Every optional key is an own key, even when undefined: the router lays these over the parent
// route's unvalidated search, where a key left out would keep its raw value.
export const issuesSearchFromUrl = (raw: Record<string, unknown>): IssuesSearch => ({
  who:
    raw.who === "assigned" || raw.who === "authored" || raw.who === "mentioned" ? raw.who : "all",
  status: raw.status === "closed" || raw.status === "all" ? raw.status : "open",
  hideProjects: projectPairs(raw.hideProjects),
  host: bounded(raw.host),
  q: bounded(raw.q),
  label: labels(raw.label),
  assignee: bounded(raw.assignee),
  order: raw.order === "created" ? "created" : undefined,
  selectedEnvironmentId: bounded(raw.selectedEnvironmentId) as EnvironmentId | undefined,
  selectedProjectId: bounded(raw.selectedProjectId) as ProjectId | undefined,
  selectedHost: bounded(raw.selectedHost),
  tracker: bounded(raw.tracker),
  scope: bounded(raw.scope),
  key: bounded(raw.key),
});

export const clearedIssueSelection = {
  selectedEnvironmentId: undefined,
  selectedProjectId: undefined,
  selectedHost: undefined,
  tracker: undefined,
  scope: undefined,
  key: undefined,
} as const satisfies Partial<Record<keyof IssuesSearch, undefined>>;

/**
 * One choice per project: projects on one repository can read different Linear teams. Scratch
 * projects stay, since Settings can bind one to a Linear team.
 */
export const issueFilterProjects = (
  projects: ReadonlyArray<EnvironmentProject>,
  environmentLabels: ReadonlyMap<EnvironmentId, string>,
) =>
  pullRequestFilterProjects(
    projects.map((project) => ({ ...project, repositoryIdentity: null })),
    environmentLabels,
  );

/** The same key as `pullRequestProjectKey`. */
const projectKey = (project: { readonly id: ProjectId; readonly environmentId: EnvironmentId }) =>
  JSON.stringify([project.environmentId, project.id]);

export const issueProjectKeys = (pairs: IssuesSearch["hideProjects"]): ReadonlySet<string> =>
  new Set((pairs ?? []).map((pair) => JSON.stringify(pair)));

/**
 * Each environment leaves out its hidden projects, named from the saved pairs so a listing sent
 * before the project list loads still leaves them out. One with every project hidden is not read.
 * Rows past the request limit are hidden on the client.
 */
export function issueListTargets(
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly connection: { readonly phase: EnvironmentConnectionPhase };
  }>,
  projects: ReadonlyArray<{ readonly id: ProjectId; readonly environmentId: EnvironmentId }>,
  hidden: IssuesSearch["hideProjects"],
  input: IssueListInput,
): ReadonlyArray<IssueListTarget> {
  const keys = issueProjectKeys(hidden);
  const candidates = environments.flatMap(({ environmentId, connection }) => {
    const own = projects.filter((project) => project.environmentId === environmentId);
    if (own.length > 0 && own.every((project) => keys.has(projectKey(project)))) return [];
    const excludeProjectIds = (
      own.length > 0
        ? own.filter((project) => keys.has(projectKey(project))).map((project) => project.id)
        : (hidden ?? [])
            .filter(([environment]) => environment === environmentId)
            .map(([, projectId]) => projectId)
    ).slice(0, ISSUE_LIST_MAX_EXCLUDED_PROJECTS);
    const target = {
      environmentId,
      input: excludeProjectIds.length ? { ...input, excludeProjectIds } : input,
    };
    return [{ phase: connection.phase, target }];
  });
  // A sleeping machine can still advertise cached capabilities. Keep actionable failures
  // and the offline state when the user's remaining scope has no connected source.
  const hasConnected = candidates.some(({ phase }) => phase === "connected");
  return candidates.flatMap(({ phase, target }) =>
    !hasConnected || phase === "connected" || phase === "error" || phase === "unsupported"
      ? [target]
      : [],
  );
}

export function issueImportTargets(
  value: string,
  projects: readonly EnvironmentProject[],
  pages: readonly { environmentId: EnvironmentId; scopes: readonly IssueScopeRef[] }[],
) {
  const url = URL.parse(value);
  if (!url || url.username || url.password || !/^https?:$/.test(url.protocol)) return [];
  const parsed = sourceControlClients.parseIssueUrl(value);
  const targets: { environmentId: EnvironmentId; input: IssueRef }[] = [];
  for (const { environmentId, scopes } of pages) {
    // Server scopes also include GitLab sources that have no corresponding checkout.
    const onHost = parsed
      ? scopes.filter(
          (scope) =>
            String(scope.tracker) === parsed.definition.kind &&
            (scope.host === url.host || scope.host === parsed.link.host),
        )
      : [];
    const exact = onHost.filter((scope) => scope.host === url.host);
    const candidates = exact.length ? exact : onHost;
    const match =
      candidates.find((scope) => scope.scope.toLowerCase() === parsed?.link.scope.toLowerCase()) ??
      candidates[0];
    if (match && parsed) {
      targets.push({
        environmentId,
        input: {
          projectId: match.projectId,
          tracker: match.tracker,
          ...(match.host ? { host: match.host } : {}),
          scope: parsed.link.scope,
          key: parsed.link.key,
        },
      });
      continue;
    }
    const resolved = resolveIssueLinkTarget({
      url: value,
      projects: projects.filter((project) => project.environmentId === environmentId),
    });
    if (resolved) targets.push({ environmentId, input: resolved.ref });
  }
  return targets;
}
