import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import { SpecGraphError } from "@t3tools/contracts/specGraph";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import { isGitImport, parseTurnDiffFilesFromNumstat } from "../checkpointing/Diffs.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as SpecGraphService from "./SpecGraphService.ts";
import { isSpec, parseFile } from "./model/parse.ts";

const isSpecGraphError = Schema.is(SpecGraphError);

function prose(body: string) {
  const lines: string[] = [];
  let historyDepth: number | undefined;
  for (const line of body.replaceAll(/<!--[\s\S]*?-->/gu, "").split(/\r?\n/u)) {
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/u.exec(line);
    if (heading) {
      const depth = heading[1]!.length;
      if (historyDepth !== undefined && depth > historyDepth) continue;
      historyDepth =
        /^(?:change\s?log|change history|revision history|history|变更记录|更新记录|修订记录)(?:\s|$)/iu.test(
          heading[2]!,
        )
          ? depth
          : undefined;
      continue;
    }
    if (
      historyDepth !== undefined ||
      /^\s*(?:last updated|updated at|更新时间|最后更新)\s*[:：]/iu.test(line)
    )
      continue;
    lines.push(line);
  }
  return lines.join(" ").replaceAll(/\s+/gu, " ").trim();
}

export class SpecSyncService extends Context.Service<
  SpecSyncService,
  {
    readonly check: (input: {
      readonly cwd: string;
      readonly fromRef: CheckpointRef;
      readonly toRef: CheckpointRef;
      readonly excludePaths?: ReadonlyArray<string>;
    }) => Effect.Effect<string | undefined, SpecGraphError>;
  }
>()("t3/spec/SpecSyncService") {}

const make = Effect.gen(function* () {
  const checkpoints = yield* CheckpointStore.CheckpointStore;
  const process = yield* VcsProcess.VcsProcess;
  const specs = yield* SpecGraphService.SpecGraphService;

  const readSpec = Effect.fn("SpecSyncService.readSpec")(function* (
    cwd: string,
    ref: CheckpointRef,
  ) {
    const entry = yield* process.run({
      cwd,
      command: "git",
      args: ["ls-tree", "-z", ref, "--", "SPEC.md"],
      operation: "SpecSyncService.readSpec",
      maxOutputBytes: 4096,
    });
    if (entry.stdout === "") return "";
    // A spec must be a regular blob; never follow a repository-controlled symlink.
    if (!/^100(?:644|755) blob /u.test(entry.stdout)) return "";
    const result = yield* process.run({
      cwd,
      command: "git",
      args: ["show", "--no-textconv", `${ref}:./SPEC.md`],
      operation: "SpecSyncService.readSpec",
      maxOutputBytes: 512 * 1024,
    });
    if (result.stdoutTruncated || result.stdoutInvalidUtf8)
      return yield* new SpecGraphError({ reason: "scan_incomplete", paths: ["SPEC.md"] });
    return result.stdout;
  });

  const check = Effect.fn("SpecSyncService.check")(
    function* (input: {
      readonly cwd: string;
      readonly fromRef: CheckpointRef;
      readonly toRef: CheckpointRef;
      readonly excludePaths?: ReadonlyArray<string>;
    }) {
      const refs = {
        cwd: input.cwd,
        fromCheckpointRef: input.fromRef,
        toCheckpointRef: input.toRef,
      };
      const [diff, authored] = yield* Effect.all([
        checkpoints.diffCheckpoints({
          ...refs,
          fallbackFromToHead: false,
          ignoreWhitespace: false,
          format: "numstat",
          maxOutputBytes: 512 * 1024,
          ...(input.excludePaths === undefined ? {} : { excludePaths: input.excludePaths }),
        }),
        checkpoints.listAuthoredPaths(refs),
      ]);
      const codeChanged = parseTurnDiffFilesFromNumstat(diff).some(
        (file) =>
          (!file.path.toLowerCase().endsWith(".md") ||
            (file.previousPath !== undefined &&
              !file.previousPath.toLowerCase().endsWith(".md"))) &&
          !isGitImport(file, authored),
      );
      if (!codeChanged) return;

      const [before, after] = yield* Effect.all([
        readSpec(input.cwd, input.fromRef),
        readSpec(input.cwd, input.toRef),
      ]);
      const current = parseFile(after);
      if (!isSpec(parseFile(before).frontmatter) && !isSpec(current.frontmatter)) return;
      if (!isSpec(current.frontmatter))
        return "Create or repair SPEC.md with unique id and type frontmatter and describe the implemented functionality, boundaries and design.";
      const body = prose(current.body);
      if (!body || body === prose(parseFile(before).body))
        return "Update the functionality, boundaries and design prose in SPEC.md to match this code change. Frontmatter, comments and whitespace alone do not count.";

      const validation = yield* specs.validate({ cwd: input.cwd });
      if (!validation.complete || validation.errorCount > 0)
        return "Run spec_validate and repair the graph errors or incomplete scan before completing the code change.";
    },
    (effect) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isSpecGraphError(cause)
            ? cause
            : new SpecGraphError({ reason: "io_error", paths: ["SPEC.md"], cause }),
        ),
      ),
  );
  return SpecSyncService.of({ check });
});

export const layer = Layer.effect(SpecSyncService, make);
