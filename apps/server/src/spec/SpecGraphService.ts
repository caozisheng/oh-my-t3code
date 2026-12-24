// oxlint-disable effecttsgo/node-builtin-import -- The spec index uses Node directory entries and realpath checks to bound scans and reject escaping symlinks.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import {
  SpecGraphError,
  type SpecDiagnostic,
  type SpecSearchInput,
  type SpecSearchResult,
  type SpecGrepInput,
  type SpecGrepResult,
  type SpecGetInput,
  type SpecGetResult,
  type SpecSliceInput,
  type SpecSliceResult,
  type SpecValidateInput,
  type SpecValidateResult,
} from "@t3tools/contracts/specGraph";
import type {
  ProjectSpecGraphNode,
  ProjectSpecGraphInput,
  ProjectSpecStatusInput,
  ProjectSpecStatusResult,
} from "@t3tools/contracts/project";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { buildGraph, type SpecNode } from "./model/graph.ts";
import { parseFile, isSpec, list, scalar } from "./model/parse.ts";
import { graphSlice, grepSpecs, type SpecContentEntry } from "./model/query.ts";
import { indexSections, searchSpecs, type SectionIndex } from "./model/search.ts";
import { validateGraph } from "./model/validate.ts";
const isSpecGraphError = Schema.is(SpecGraphError);

export const IGNORED_SPEC_DIRECTORIES = new Set([
  ".git",
  ".worktrees",
  ".repos",
  ".t3",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".claude",
  ".superpowers",
  ".gsd",
  ".mockups",
  ".playwright-mcp",
]);
export const specContentVersion = (content: string) =>
  NodeCrypto.createHash("sha256").update(content).digest("hex");
const MAX_FILE_BYTES = 512 * 1024;
const MAX_ROOT_BYTES = 16 * 1024 * 1024;
const MAX_RESULT_BYTES = 24 * 1024;
const text = (value: string) => value.slice(0, 512);

function wireNode(node: SpecNode): ProjectSpecGraphNode {
  const fm = node.frontmatter;
  const value: ProjectSpecGraphNode = {
    id: node.id,
    type: node.type,
    title: node.title || node.id,
    path: node.path,
    ...(scalar(fm, "status") ? { status: scalar(fm, "status") } : {}),
    ...(scalar(fm, "parent") ? { parent: scalar(fm, "parent") } : {}),
    dependsOn: list(fm, "depends-on"),
    references: list(fm, "references"),
    implements: list(fm, "implements"),
    covers: list(fm, "covers"),
    tags: list(fm, "tags"),
  };
  if (Buffer.byteLength(JSON.stringify(value)) > 8 * 1024)
    throw new SpecGraphError({ reason: "not_indexable", paths: [node.path.slice(0, 1024)] });
  return value;
}

function wireNodes(nodes: readonly SpecNode[]) {
  return nodes.flatMap((node) => {
    try {
      return [wireNode(node)];
    } catch {
      return [];
    }
  });
}

interface FileRecord {
  signature: string;
  bytes: number;
  content: string;
  entry: SpecContentEntry | null;
}
interface Snapshot {
  records: Map<string, FileRecord>;
  entries: SpecContentEntry[];
  graph: ReturnType<typeof buildGraph>;
  diagnostics: SpecDiagnostic[];
  revision: string;
  complete: boolean;
  bytes: number;
  sections?: SectionIndex;
}

const diagnostic = (
  code: string,
  paths: string[],
  ids: string[],
  message: string,
  severity: "error" | "warning" = "error",
): SpecDiagnostic => {
  const safePaths = bounded(paths.slice(0, 12), 4 * 1024);
  const safeIds = bounded(ids.slice(0, 12), 2 * 1024);
  return {
    code,
    paths: safePaths,
    ids: safeIds,
    message,
    severity,
    ...(safePaths.length < paths.length || safeIds.length < ids.length ? { truncated: true } : {}),
  };
};

async function scan(
  root: string,
  previous: Snapshot | undefined,
  refresh: boolean,
  signal: AbortSignal,
): Promise<Snapshot> {
  const records = new Map<string, FileRecord>();
  const entries: SpecContentEntry[] = [];
  const diagnostics: SpecDiagnostic[] = [];
  const pending = [""];
  let directories = 0;
  let markdown = 0;
  let bytes = 0;
  let complete = true;
  const addRecord = (relative: string, record: FileRecord) => {
    records.set(relative, record);
    if (record.entry) entries.push(record.entry);
    else if (
      /^\uFEFF?---\r?\n/u.test(record.content) &&
      (/^specs?\.md$/i.test(NodePath.basename(relative)) ||
        /^\s*(?:id|type):/mu.test(record.content))
    ) {
      complete = false;
      diagnostics.push(
        diagnostic(
          "invalid_frontmatter",
          [relative],
          [],
          "The spec candidate has invalid or incomplete identity fields.",
        ),
      );
    }
  };
  outer: for (let index = 0; index < pending.length; index++) {
    signal.throwIfAborted();
    if (++directories > 10_000) {
      complete = false;
      break;
    }
    const directory = pending[index]!;
    const absolute = NodePath.join(root, directory);
    const children = await NodeFSP.readdir(absolute, { withFileTypes: true }).catch(
      (cause: unknown) => {
        if (index === 0) throw cause;
        complete = false;
        diagnostics.push(
          diagnostic(
            "scan_incomplete",
            [directory],
            [],
            "A directory could not be read.",
            "warning",
          ),
        );
        return [];
      },
    );
    if (directory && children.some((child) => child.name === ".git")) continue;
    children.sort(
      (a, b) =>
        a.name.normalize("NFC").localeCompare(b.name.normalize("NFC")) ||
        a.name.localeCompare(b.name),
    );
    for (const child of children) {
      signal.throwIfAborted();
      const relative = directory ? `${directory}/${child.name}` : child.name;
      const full = NodePath.join(root, relative);
      if (child.isDirectory()) {
        if (IGNORED_SPEC_DIRECTORIES.has(child.name.toLowerCase())) continue;
        pending.push(relative);
        continue;
      }
      if (!child.isFile() || !child.name.toLowerCase().endsWith(".md")) continue;
      if (++markdown > 2_000 || entries.length >= 1_000 || bytes >= MAX_ROOT_BYTES) {
        complete = false;
        break outer;
      }
      const cached = !refresh ? previous?.records.get(relative) : undefined;
      if (cached) {
        const stat = await NodeFSP.stat(full).catch(() => null);
        if (
          stat?.isFile() &&
          cached.signature === `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}` &&
          bytes + cached.bytes <= MAX_ROOT_BYTES
        ) {
          bytes += cached.bytes;
          addRecord(relative, cached);
          continue;
        }
      }
      const handle = await NodeFSP.open(full, "r").catch(() => null);
      if (handle === null) {
        complete = false;
        diagnostics.push(
          diagnostic(
            "file_unreadable",
            [relative],
            [],
            "A Markdown file could not be read.",
            "warning",
          ),
        );
        continue;
      }
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) continue;
        const signature = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
        const prefix = Buffer.alloc(Math.min(stat.size + 1, 4096, MAX_ROOT_BYTES - bytes));
        let prefixBytes = 0;
        while (prefixBytes < prefix.length) {
          const part = await handle.read(
            prefix,
            prefixBytes,
            prefix.length - prefixBytes,
            prefixBytes,
          );
          if (part.bytesRead === 0) break;
          prefixBytes += part.bytesRead;
        }
        bytes += prefixBytes;
        const start = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          prefix.subarray(0, prefixBytes),
          { stream: true },
        );
        const firstLine = start
          .replace(/^\uFEFF/u, "")
          .split("\n", 1)[0]!
          .trim();
        // A partial line of whitespace or dashes may still become an opening fence.
        if (firstLine !== "---" && (start.includes("\n") || !/^-{0,3}$/u.test(firstLine))) {
          addRecord(relative, { signature, bytes: prefixBytes, content: start, entry: null });
          continue;
        }
        if (stat.size > MAX_FILE_BYTES || bytes + stat.size - prefixBytes > MAX_ROOT_BYTES) {
          complete = false;
          diagnostics.push(
            diagnostic(
              "file_too_large",
              [relative],
              [],
              "The Markdown read budget was exceeded.",
              "warning",
            ),
          );
          continue;
        }
        const buffer = Buffer.alloc(Math.min(stat.size + 1, MAX_FILE_BYTES + 1));
        prefix.copy(buffer, 0, 0, prefixBytes);
        let bytesRead = prefixBytes;
        while (bytesRead < buffer.length) {
          const part = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
          if (part.bytesRead === 0) break;
          bytesRead += part.bytesRead;
        }
        bytes += bytesRead - prefixBytes;
        if (bytesRead > MAX_FILE_BYTES) {
          complete = false;
          continue;
        }
        const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          buffer.subarray(0, bytesRead),
        );
        const { frontmatter } = parseFile(content);
        const entry = isSpec(frontmatter) ? { path: relative, content, frontmatter } : null;
        addRecord(relative, { signature, bytes: bytesRead, content, entry });
      } catch {
        complete = false;
        diagnostics.push(
          diagnostic(
            "file_unreadable",
            [relative],
            [],
            "A Markdown file could not be decoded.",
            "warning",
          ),
        );
      } finally {
        await handle.close();
      }
    }
  }
  const graph = buildGraph(entries);
  for (const node of graph.nodes.values()) {
    try {
      wireNode(node);
    } catch {
      complete = false;
      diagnostics.push(
        diagnostic(
          "metadata_too_large",
          [node.path],
          [node.id],
          "Spec metadata exceeds the response budget.",
        ),
      );
    }
  }
  const report = validateGraph(graph);
  diagnostics.push(
    ...report.duplicateIds.map(({ id, paths }) =>
      diagnostic("duplicate_id", paths, [id], "The spec id is not unique."),
    ),
  );
  diagnostics.push(
    ...report.danglingLinks.map(({ from, fromPath, target, kind }) =>
      diagnostic(
        "dangling_link",
        [fromPath],
        [from, target],
        `The ${kind} target is missing or ambiguous.`,
      ),
    ),
  );
  diagnostics.push(
    ...report.parentCycles.map(({ ids }) =>
      diagnostic(
        "parent_cycle",
        ids.flatMap((id) => graph.nodes.get(id)?.path ?? []),
        ids,
        "The parent links contain a cycle.",
      ),
    ),
  );
  for (const record of records.values()) {
    if (record.entry && !scalar(record.entry.frontmatter, "title"))
      diagnostics.push(
        diagnostic(
          "missing_title",
          [record.entry.path],
          [scalar(record.entry.frontmatter, "id")!],
          "The spec has no title.",
          "warning",
        ),
      );
  }
  if (!complete)
    diagnostics.push(
      diagnostic(
        "scan_incomplete",
        [],
        [],
        "The spec scan is incomplete; structural writes are unavailable.",
        "warning",
      ),
    );
  const revision = specContentVersion(
    JSON.stringify(
      [...records].map(([path, record]) => [
        path,
        record.signature,
        specContentVersion(record.content),
      ]),
    ) + complete,
  );
  return {
    records,
    entries,
    graph,
    diagnostics,
    revision,
    complete,
    bytes,
    ...(previous?.revision === revision && previous.sections
      ? { sections: previous.sections }
      : {}),
  };
}

function bounded<A>(items: readonly A[], max = MAX_RESULT_BYTES): A[] {
  const result: A[] = [];
  let bytes = 2;
  for (const item of items) {
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > max) break;
    result.push(item);
  }
  return result;
}

function pageOffset(cursor: string | undefined, revision: string, query: unknown): number {
  if (!cursor) return 0;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "revision" in parsed &&
      "query" in parsed &&
      "offset" in parsed &&
      parsed.revision === revision &&
      parsed.query === specContentVersion(JSON.stringify(query)) &&
      typeof parsed.offset === "number" &&
      Number.isSafeInteger(parsed.offset) &&
      parsed.offset >= 0
    )
      return parsed.offset;
  } catch {
    /* Invalid cursors are treated like expired snapshots. */
  }
  throw new SpecGraphError({ reason: "cursor_stale", paths: [] });
}
const cursorFor = (revision: string, query: unknown, offset: number) =>
  Buffer.from(
    JSON.stringify({ revision, query: specContentVersion(JSON.stringify(query)), offset }),
  ).toString("base64url");

export class SpecGraphService extends Context.Service<
  SpecGraphService,
  {
    readonly status: (
      input: ProjectSpecStatusInput,
    ) => Effect.Effect<ProjectSpecStatusResult, SpecGraphError>;
    readonly snapshot: (
      input: ProjectSpecGraphInput,
    ) => Effect.Effect<{ nodes: ProjectSpecGraphNode[]; truncated: boolean }, SpecGraphError>;
    readonly search: (input: SpecSearchInput) => Effect.Effect<SpecSearchResult, SpecGraphError>;
    readonly grep: (input: SpecGrepInput) => Effect.Effect<SpecGrepResult, SpecGraphError>;
    readonly get: (input: SpecGetInput) => Effect.Effect<SpecGetResult, SpecGraphError>;
    readonly slice: (input: SpecSliceInput) => Effect.Effect<SpecSliceResult, SpecGraphError>;
    readonly validate: (
      input: SpecValidateInput,
    ) => Effect.Effect<SpecValidateResult, SpecGraphError>;
    readonly record: (
      input: SpecGetInput,
    ) => Effect.Effect<{ path: string; content: string; complete: boolean }, SpecGraphError>;
    readonly assertNewId: (cwd: string, id: string) => Effect.Effect<void, SpecGraphError>;
    readonly invalidate: (cwd: string) => Effect.Effect<void>;
  }
>()("t3/spec/SpecGraphService") {}

const make = Effect.gen(function* () {
  const lock = yield* KeyedLock.make<string>();
  const cache = new Map<string, Snapshot>();
  const load = Effect.fn("SpecGraphService.load")(function* (cwd: string, refresh = false) {
    const root = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(NodePath.resolve(cwd)),
      catch: (cause) => new SpecGraphError({ reason: "io_error", paths: [], cause }),
    });
    return yield* lock.withLock(
      root,
      Effect.gen(function* () {
        const previous = cache.get(root);
        const snapshot = yield* Effect.tryPromise({
          try: (signal) => scan(root, previous, refresh, signal),
          catch: (cause) => new SpecGraphError({ reason: "io_error", paths: [root], cause }),
        });
        cache.delete(root);
        cache.set(root, snapshot);
        let total = [...cache.values()].reduce((sum, value) => sum + value.bytes, 0);
        for (const [key, value] of cache) {
          if (cache.size <= 8 && total <= 64 * 1024 * 1024) break;
          cache.delete(key);
          total -= value.bytes;
        }
        return snapshot;
      }),
    );
  });
  const find = (snapshot: Snapshot, id: string) => {
    if (snapshot.graph.duplicateIds.has(id))
      throw new SpecGraphError({
        reason: "ambiguous_id",
        paths: bounded(snapshot.graph.duplicateIds.get(id)!, 4 * 1024),
      });
    const node = snapshot.graph.nodes.get(id);
    if (!node) throw new SpecGraphError({ reason: "not_found", paths: [] });
    return node;
  };
  const query = <A>(operation: string, run: () => A) =>
    Effect.try({
      try: run,
      catch: (cause) =>
        isSpecGraphError(cause)
          ? cause
          : new SpecGraphError({ reason: "invalid_request", paths: [], cause }),
    }).pipe(Effect.withSpan(operation));
  return SpecGraphService.of({
    status: Effect.fn("SpecGraphService.status")((input) =>
      Effect.tryPromise({
        try: async (signal) => {
          const root = NodePath.resolve(input.cwd);
          if (!(await NodeFSP.stat(root)).isDirectory())
            throw new Error("Workspace is not a directory");
          const file = NodePath.join(root, "SPEC.md");
          const stat = await NodeFSP.lstat(file).catch((cause: unknown) => {
            if (cause && typeof cause === "object" && "code" in cause && cause.code === "ENOENT")
              return null;
            throw cause;
          });
          if (!stat?.isFile()) return { enabled: false };
          const handle = await NodeFSP.open(file, "r");
          try {
            const buffer = Buffer.alloc(64 * 1024);
            let length = 0;
            while (length < buffer.length) {
              signal.throwIfAborted();
              const part = await handle.read(
                buffer,
                length,
                Math.min(4096, buffer.length - length),
                length,
              );
              length += part.bytesRead;
              const content = new TextDecoder("utf-8", { fatal: true }).decode(
                buffer.subarray(0, length),
                { stream: part.bytesRead > 0 },
              );
              if (!/^\uFEFF?\s*---\s*(?:\r?\n|$)/u.test(content)) return { enabled: false };
              const complete = part.bytesRead === 0;
              if (
                /\r?\n[\t ]*---[\t ]*\r?\n/u.test(content) ||
                (complete && /\r?\n[\t ]*---[\t ]*$/u.test(content))
              )
                return { enabled: isSpec(parseFile(content).frontmatter) };
              if (part.bytesRead === 0) return { enabled: false };
            }
            throw new SpecGraphError({ reason: "scan_incomplete", paths: ["SPEC.md"] });
          } finally {
            await handle.close();
          }
        },
        catch: (cause) =>
          isSpecGraphError(cause)
            ? cause
            : new SpecGraphError({ reason: "io_error", paths: ["SPEC.md"], cause }),
      }),
    ),
    snapshot: Effect.fn("SpecGraphService.snapshot")(function* (input) {
      const snapshot = yield* load(input.cwd, input.refresh);
      const all = wireNodes([...snapshot.graph.nodes.values()]);
      const nodes = bounded(all, 256 * 1024);
      return { nodes, truncated: !snapshot.complete || nodes.length < all.length };
    }),
    get: Effect.fn("SpecGraphService.get")(function* (input) {
      const snapshot = yield* load(input.cwd);
      return yield* query("SpecGraphService.resolve", () => {
        const node = find(snapshot, input.id);
        const outgoing = bounded(
          snapshot.graph.edges.filter((edge) => edge.from === input.id),
          8 * 1024,
        );
        const incoming = bounded(
          snapshot.graph.edges.filter((edge) => edge.to === input.id),
          8 * 1024,
        );
        return {
          node: wireNode(node),
          outgoing,
          incoming,
          contentVersion: specContentVersion(snapshot.records.get(node.path)!.content),
          truncated:
            !snapshot.complete ||
            outgoing.length + incoming.length <
              snapshot.graph.edges.filter((edge) => edge.from === input.id || edge.to === input.id)
                .length,
        };
      });
    }),
    record: Effect.fn("SpecGraphService.record")(function* (input) {
      const snapshot = yield* load(input.cwd, true);
      return yield* query("SpecGraphService.resolveRecord", () => {
        const node = find(snapshot, input.id);
        return {
          path: node.path,
          content: snapshot.records.get(node.path)!.content,
          complete: snapshot.complete,
        };
      });
    }),
    assertNewId: Effect.fn("SpecGraphService.assertNewId")(function* (cwd, id) {
      const snapshot = yield* load(cwd, true);
      if (!snapshot.complete)
        return yield* new SpecGraphError({ reason: "scan_incomplete", paths: [] });
      if (snapshot.graph.nodes.has(id) || snapshot.graph.duplicateIds.has(id))
        return yield* new SpecGraphError({ reason: "already_exists", paths: [] });
    }),
    search: Effect.fn("SpecGraphService.search")(function* (input) {
      const snapshot = yield* load(input.cwd);
      const { cursor, ...request } = input;
      const offset = yield* query("SpecGraphService.searchCursor", () =>
        pageOffset(cursor, snapshot.revision, request),
      );
      const index = indexSections(snapshot.entries, snapshot.sections);
      if (!input.status && !input.includeCompleted) {
        for (const value of cache.values()) if (value !== snapshot) delete value.sections;
        snapshot.sections = index;
      }
      const result = searchSpecs(index, input.queries, {
        ...input,
        ...(input.includeCompleted ? { includeCompleted: true } : {}),
        limit: Math.min(input.limit ?? 8, 25),
        offset,
      });
      const hits = bounded(
        result.hits.map((hit) => ({
          id: hit.id,
          path: hit.path,
          title: text(hit.title),
          heading: text(hit.heading),
          line: hit.line,
          endLine: hit.endLine,
          snippet: text(hit.snippet),
          score: hit.score,
          ...(snapshot.graph.duplicateIds.has(hit.id) ? { ambiguous: true } : {}),
        })),
      );
      return {
        hits,
        total: result.total,
        revision: snapshot.revision,
        truncated: !snapshot.complete || offset + hits.length < result.total,
        nextCursor:
          offset + hits.length < result.total && hits.length > 0
            ? cursorFor(snapshot.revision, request, offset + hits.length)
            : null,
      };
    }),
    grep: Effect.fn("SpecGraphService.grep")(function* (input) {
      const snapshot = yield* load(input.cwd);
      const { cursor, ...request } = input;
      const offset = yield* query("SpecGraphService.grepCursor", () =>
        pageOffset(cursor, snapshot.revision, request),
      );
      const result = grepSpecs(snapshot.entries, {
        ...input,
        ignoreCase: input.caseSensitive !== true,
        limit: Math.min(input.limit ?? 50, 200),
        offset,
        maxBytes: MAX_RESULT_BYTES - 4096,
      });
      const clipped = result.matches.map((match) => {
        if (match.snippet.length <= 512) return match;
        const haystack = input.caseSensitive ? match.snippet : match.snippet.toLowerCase();
        const needle = input.caseSensitive ? input.pattern : input.pattern.toLowerCase();
        const start = Math.max(0, haystack.indexOf(needle) - 48);
        return {
          ...match,
          snippet: match.snippet.slice(start, start + Math.max(512, needle.length + 48)),
        };
      });
      const matches = bounded(clipped);
      const more = result.truncated || matches.length < result.matches.length;
      return {
        matches,
        nextCursor: more ? cursorFor(snapshot.revision, request, offset + matches.length) : null,
        revision: snapshot.revision,
        truncated:
          !snapshot.complete ||
          more ||
          matches.some((match, index) => match.snippet !== result.matches[index]!.snippet),
      };
    }),
    slice: Effect.fn("SpecGraphService.slice")(function* (input) {
      const snapshot = yield* load(input.cwd);
      yield* query("SpecGraphService.sliceRoot", () => find(snapshot, input.root));
      const result = graphSlice(snapshot.graph, { ...input, depth: Math.min(input.depth ?? 1, 5) });
      const nodes = bounded(wireNodes(result.nodes.slice(0, 200)), 16 * 1024);
      const visible = new Set(nodes.map((node) => node.id));
      const edges = bounded(
        result.edges.filter((edge) => visible.has(edge.from) || visible.has(edge.to)).slice(0, 400),
        6 * 1024,
      );
      const unresolved = bounded(result.missing.slice(0, 32), 2 * 1024);
      return {
        nodes,
        edges,
        unresolved,
        revision: snapshot.revision,
        truncated:
          !snapshot.complete ||
          unresolved.length < result.missing.length ||
          nodes.length < result.nodes.length ||
          edges.length < result.edges.length,
      };
    }),
    validate: Effect.fn("SpecGraphService.validate")(function* (input) {
      const snapshot = yield* load(input.cwd);
      const { cursor, ...request } = input;
      const offset = yield* query("SpecGraphService.validateCursor", () =>
        pageOffset(cursor, snapshot.revision, request),
      );
      const diagnostics = bounded(
        snapshot.diagnostics.slice(offset, offset + Math.min(input.limit ?? 50, 200)),
      );
      const next = offset + diagnostics.length;
      return {
        diagnostics,
        errorCount: snapshot.diagnostics.filter((item) => item.severity === "error").length,
        warningCount: snapshot.diagnostics.filter((item) => item.severity === "warning").length,
        complete: snapshot.complete,
        nextCursor:
          next < snapshot.diagnostics.length ? cursorFor(snapshot.revision, request, next) : null,
        revision: snapshot.revision,
      };
    }),
    invalidate: Effect.fn("SpecGraphService.invalidate")((cwd) =>
      Effect.sync(() => {
        cache.delete(NodePath.resolve(cwd));
      }),
    ),
  });
});

export const layer = Layer.effect(SpecGraphService, make);
