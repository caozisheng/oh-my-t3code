import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type { CodexSettings } from "@t3tools/contracts/settings";
import { DEFAULT_TEXT_GENERATION_REASONING_EFFORT } from "@t3tools/contracts/model";
import type { ServerProvider } from "@t3tools/contracts/server";
import { TextGenerationError } from "@t3tools/contracts/git";
import type { LocalReviewDiagnostics } from "@t3tools/contracts/localReview";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import {
  codexExecLaunchArgs,
  codexMcpListLaunchArgs,
  resolveCodexLaunchArgs,
} from "../provider/codexLaunchArgs.ts";
import { codexAppServerEnvironment, probeCodexCliVersion } from "../provider/CodexProvider.ts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import {
  normalizeCliError,
  toJsonSchemaObject,
} from "@t3tools/provider-core/server/textGenerationUtils";
import {
  codexModelFamily,
  getModelSelectionStringOptionValue,
  readCustomModelEntries,
} from "@t3tools/shared/model";
import { getCodexServiceTierOptionValue } from "../codexModelOptions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

const CODEX_TIMEOUT_MS = 180_000;
const CODEX_MCP_LIST_TIMEOUT_MS = 10_000;
// Plugins/apps add MCP servers; use trailing config overrides because --disable loses to user -c flags.
// Codex also reads the legacy connectors key for apps.
const CODEX_NO_PLUGIN_ARGS = [
  "--config",
  "features.connectors=false",
  "--config",
  "features.plugins=false",
  "--config",
  "features.apps=false",
] as const;
const CodexMcpServers = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ name: Schema.String, enabled: Schema.Boolean })),
);
const decodeCodexMcpServers = Schema.decodeEffect(CodexMcpServers);

// mcp_servers={} merges instead of replacing; disable named entries and quote dotted names.
const codexMcpServersOff = (names: ReadonlyArray<string>): string | null =>
  names.length === 0
    ? null
    : `mcp_servers={${names.map((name) => `${JSON.stringify(name)}={enabled=false}`).join(",")}}`;
// Codex splits -c keys at the first "=" and on every dot, so only those names take a dotted flag.
const codexMcpServerOffFlags = (names: ReadonlyArray<string>) =>
  names.flatMap((name) =>
    name.includes(".") || name.includes("=")
      ? []
      : ["--config", `mcp_servers.${name}.enabled=false`],
  );
const encodeJsonString = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownEffect(Schema.Json);
const decodeDiagnosticEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      message: Schema.optionalKey(Schema.String),
      error: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
      item: Schema.optionalKey(
        Schema.Struct({
          type: Schema.String,
          message: Schema.optionalKey(Schema.String),
          status: Schema.optionalKey(Schema.String),
          exit_code: Schema.optionalKey(Schema.NullOr(Schema.Number)),
          aggregated_output: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
);
const MAX_DIAGNOSTIC_FRAME_CHARS = 64_000;
type DiagnosticState = { -readonly [K in keyof LocalReviewDiagnostics]: LocalReviewDiagnostics[K] };

const consumeDiagnosticEvents = Effect.fn("CodexTextGeneration.consumeDiagnosticEvents")(function* <
  E,
>(stream: Stream.Stream<Uint8Array, E>, diagnostics: DiagnosticState) {
  let pending = "";
  let oversized = false;
  const classify = (
    output: string,
    source: NonNullable<LocalReviewDiagnostics["refusalSource"]>,
  ) => {
    let refusal: LocalReviewDiagnostics["refusal"];
    if (
      /(?:blocked|rejected|forbidden) by (?:the )?(?:tool )?policy|tool policy (?:blocked|rejected|forbade)/i.test(
        output,
      )
    )
      refusal = "policy";
    else if (/sandbox.*(?:denied|reject|block)|(?:denied|reject|block).*sandbox/i.test(output))
      refusal = "sandbox";
    else if (/approval.*(?:denied|reject|fail)|(?:denied|reject).*approval/i.test(output))
      refusal = "approval";
    else if (/permission denied|access is denied|\bEACCES\b|\bEPERM\b/i.test(output))
      refusal = "permission";
    if (refusal !== undefined && (diagnostics.refusal === undefined || source === "cli_error")) {
      diagnostics.refusal = refusal;
      diagnostics.refusalSource = source;
    }
  };
  const consume = (line: string) => {
    if (!line.trim()) return;
    const decoded = decodeDiagnosticEvent(line);
    if (Option.isNone(decoded)) {
      diagnostics.eventsTruncated = true;
      return;
    }
    const event = decoded.value;
    if (diagnostics.eventsObserved === 1_000_000) diagnostics.eventsTruncated = true;
    diagnostics.eventsObserved = Math.min(1_000_000, diagnostics.eventsObserved + 1);
    if (event.type === "error") classify(event.message ?? "", "cli_error");
    if (event.type === "turn.failed") classify(event.error?.message ?? "", "cli_error");
    if (event.type === "item.completed" && event.item?.type === "error")
      classify(event.item.message ?? "", "cli_error");
    if (event.type !== "item.completed" || event.item?.type !== "command_execution") return;
    if (diagnostics.commandsCompleted === 1_000_000) diagnostics.eventsTruncated = true;
    diagnostics.commandsCompleted = Math.min(1_000_000, diagnostics.commandsCompleted + 1);
    const item = event.item;
    if (item.status !== "failed" && (item.exit_code == null || item.exit_code === 0)) return;
    diagnostics.commandsFailed = Math.min(1_000_000, diagnostics.commandsFailed + 1);
    const output = item.aggregated_output ?? "";
    // Command output is a hint, not proof that the CLI enforced a refusal.
    classify(output, "command_output");
  };
  yield* stream.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        let start = 0;
        for (;;) {
          const end = chunk.indexOf("\n", start);
          const part = chunk.slice(start, end === -1 ? undefined : end);
          if (!oversized && pending.length + part.length <= MAX_DIAGNOSTIC_FRAME_CHARS)
            pending += part;
          else {
            oversized = true;
            pending = "";
            diagnostics.eventsTruncated = true;
          }
          if (end === -1) break;
          if (!oversized) consume(pending);
          pending = "";
          oversized = false;
          start = end + 1;
        }
      }),
    ),
  );
  if (!oversized) consume(pending);
  if (diagnostics.eventsObserved === 0) diagnostics.eventsTruncated = true;
});
type CodexTextGenerationSnapshot = Pick<ServerProvider, "models" | "version" | "installedVersion">;
// Codex's own snake_case feature names; Codex special-cases an ephemeral "thread_title".
const CODEX_THREAD_SOURCE = {
  generateLocalReview: "local_review",
  generateThreadTitle: "thread_title",
  generateCommitMessage: "commit_message",
  generatePrContent: "pr_content",
  generateBranchName: "branch_name",
  generateReviewGuide: "review_guide",
  generateTranscriptionPostProcessing: "transcription_post_processing",
} as const satisfies Record<TextGenerationOperations.Operation, string>;
// Without it `codex exec` tags these threads "user", like a user's own chat. Codex 0.150 added it.
const codexThreadSourceArgs = (
  snapshot: CodexTextGenerationSnapshot,
  operation: TextGenerationOperations.Operation,
) => {
  const version =
    snapshot.installedVersion !== undefined ? snapshot.installedVersion : snapshot.version;
  return version != null &&
    parseSemver(version) !== null &&
    compareSemverVersions(version, "0.150.0") >= 0
    ? ["--thread-source", CODEX_THREAD_SOURCE[operation]]
    : [];
};
export const makeCodexTextGeneration = Effect.fn("makeCodexTextGeneration")(function* (
  codexConfig: CodexSettings,
  environment?: NodeJS.ProcessEnv,
  getSnapshot: Effect.Effect<CodexTextGenerationSnapshot> = Effect.succeed({
    models: [],
    version: null,
  }),
  resolveRuntime?: Effect.Effect<
    import("../provider/CodexManagedRuntime.ts").CodexEffectiveRuntime,
    import("@t3tools/contracts/providerSetup").ProviderSetupError,
    Scope.Scope
  >,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serverConfig = yield* Effect.service(ServerConfig.ServerConfig);
  const resolvedEnvironment = environment ?? process.env;

  const readStreamAsString = <E>(
    operation: string,
    stream: Stream.Stream<Uint8Array, E>,
  ): Effect.Effect<string, TextGenerationError> =>
    stream.pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => "",
        (acc, chunk) => acc + chunk,
      ),
      Effect.mapError((cause) =>
        normalizeCliError("codex", operation, cause, "Failed to collect process output"),
      ),
    );

  const removeTempFileDir = (filePath: string): Effect.Effect<void, never> =>
    fileSystem.remove(path.dirname(filePath), { recursive: true }).pipe(Effect.ignore);

  // Background fibers may inherit closed scopes that immediately reap temp files; write unscoped.
  const writeTempFile = (
    operation: string,
    prefix: string,
    content: string,
  ): Effect.Effect<string, TextGenerationError> =>
    fileSystem
      .makeTempFile({
        prefix: `t3code-${prefix}-${process.pid}-`,
      })
      .pipe(
        // Codex cannot open a path that runs through a symlinked temp directory (Arch's /tmp),
        // so hand it the resolved path.
        Effect.flatMap((filePath) =>
          fileSystem.realPath(filePath).pipe(Effect.orElseSucceed(() => filePath)),
        ),
        Effect.tap((filePath) =>
          fileSystem
            .writeFileString(filePath, content)
            .pipe(Effect.onError(() => removeTempFileDir(filePath))),
        ),
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: `Failed to write temp file`,
              cause,
            }),
        ),
      );

  const encodeJsonForOperation = (
    operation: TextGenerationOperations.Operation,
    value: unknown,
  ): Effect.Effect<string, TextGenerationError> =>
    encodeJsonString(value).pipe(
      Effect.mapError(
        (cause) =>
          new TextGenerationError({
            operation,
            detail: "Failed to encode structured output schema.",
            cause,
          }),
      ),
    );

  const materializeImageAttachments = Effect.fn("materializeImageAttachments")(function* (
    attachments: TextGenerationOperations.Request<Schema.Top>["attachments"],
  ) {
    if (!attachments || attachments.length === 0) {
      return [];
    }

    const imagePaths: string[] = [];
    for (const attachment of attachments) {
      if (attachment.type !== "image") {
        continue;
      }

      const resolvedPath = resolveAttachmentPath({
        attachmentsDir: serverConfig.attachmentsDir,
        attachment,
      });
      if (!resolvedPath || !path.isAbsolute(resolvedPath)) {
        continue;
      }
      const fileInfo = yield* fileSystem.stat(resolvedPath).pipe(Effect.orElseSucceed(() => null));
      if (!fileInfo || fileInfo.type !== "File") {
        continue;
      }
      imagePaths.push(resolvedPath);
    }
    return imagePaths;
  });

  // No override turns every MCP server off, so a run whose servers cannot be listed would leave
  // them able to act on the prompt; it fails instead.
  const listEnabledMcpServers = Effect.fn("listEnabledMcpServers")(function* (input: {
    readonly operation: TextGenerationOperations.Operation;
    readonly binary: string;
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly launchArgs: ReadonlyArray<string>;
  }) {
    const failed = (reason: string, cause?: unknown) =>
      Effect.logWarning("codex mcp list failed; text generation stops", { reason }).pipe(
        Effect.andThen(
          Effect.fail(
            new TextGenerationError({
              operation: input.operation,
              detail: "Codex could not list its MCP servers to turn them off for this request.",
              ...(cause === undefined ? {} : { cause }),
            }),
          ),
        ),
      );
    const listed = yield* Effect.gen(function* () {
      const spawnCommand = yield* resolveSpawnCommand(
        input.binary,
        [...input.launchArgs, ...CODEX_NO_PLUGIN_ARGS, "mcp", "list", "--json"],
        { env: input.env },
      );
      const child = yield* commandSpawner.spawn(
        ChildProcess.make(spawnCommand.command, spawnCommand.args, {
          env: input.env,
          cwd: input.cwd,
          shell: spawnCommand.shell,
          forceKillAfter: "1 second",
        }),
      );
      const [stdout, , exitCode] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.runDrain),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, exitCode };
    }).pipe(
      Effect.scoped,
      Effect.timeoutOption(CODEX_MCP_LIST_TIMEOUT_MS),
      Effect.catch((cause) => failed("spawn", cause)),
    );
    if (Option.isNone(listed)) return yield* failed("timeout");
    if (listed.value.exitCode !== 0) return yield* failed("exit");
    const servers = yield* decodeCodexMcpServers(listed.value.stdout).pipe(
      Effect.catch((cause) => failed("decode", cause)),
    );
    return servers.filter((server) => server.enabled).map((server) => server.name);
  });

  const runCodexJson = Effect.fn("runCodexJson")(function* <S extends Schema.Top>({
    operation,
    cwd,
    prompt,
    outputSchema: outputSchemaJson,
    modelSelection,
    attachments,
    investigate,
    onDiagnostics,
    evidence,
  }: TextGenerationOperations.Request<S>): Effect.fn.Return<
    S["Type"],
    TextGenerationError,
    S["DecodingServices"]
  > {
    const diagnostics: DiagnosticState = {
      phase: "setup",
      commandsCompleted: 0,
      commandsFailed: 0,
      eventsObserved: 0,
      eventsTruncated: false,
    };
    const collectDiagnostics = operation === "generateLocalReview";
    const report = () =>
      collectDiagnostics && onDiagnostics
        ? Effect.gen(function* () {
            if (evidence)
              diagnostics.evidence = { protocol: "v1", ...(yield* evidence.statistics) };
            yield* onDiagnostics({ ...diagnostics });
          })
        : Effect.void;
    return yield* Effect.gen(function* () {
      yield* report();
      const imagePaths = yield* materializeImageAttachments(attachments);
      const schemaJson = yield* encodeJsonForOperation(
        operation,
        toJsonSchemaObject(outputSchemaJson),
      );
      const schemaPath = yield* writeTempFile(operation, "codex-schema", schemaJson);
      const outputPath = yield* writeTempFile(operation, "codex-output", "").pipe(
        Effect.onError(() => removeTempFileDir(schemaPath)),
      );

      const runCodexCommand = Effect.fn("runCodexJson.runCodexCommand")(function* () {
        const resolved = resolveRuntime
          ? yield* resolveRuntime.pipe(
              Effect.mapError(
                (cause) => new TextGenerationError({ operation, detail: cause.detail }),
              ),
            )
          : undefined;
        const effectiveConfig = resolved?.config ?? codexConfig;
        const effectiveEnvironment = resolved?.environment ?? resolvedEnvironment;
        const snapshot = yield* getSnapshot;
        const models = snapshot.models;
        const requestedModel = modelSelection.model;
        const listed = models.filter((candidate) => !candidate.isCustom);
        // An unlisted slug is one this account can't run, e.g. gpt-6-luna on a ChatGPT login.
        const requestedFamily = codexModelFamily(requestedModel);
        const matchedModel =
          models.find((candidate) => candidate.slug === requestedModel)?.slug ??
          // Managed snapshots omit configured custom models; send those as requested.
          readCustomModelEntries(codexConfig.customModels).find(
            (entry) => entry.slug === requestedModel,
          )?.slug ??
          listed.find((candidate) => codexModelFamily(candidate.slug) === requestedFamily)?.slug;
        const model =
          matchedModel ??
          listed.find((candidate) => candidate.isDefault)?.slug ??
          listed.find((candidate) => !candidate.isLegacy)?.slug ??
          listed[0]?.slug ??
          requestedModel;
        // The selection's options were chosen for the requested model and may not fit a fallback.
        const fellBack = matchedModel === undefined && model !== requestedModel;
        if (evidence && fellBack)
          return yield* new TextGenerationError({
            operation,
            detail:
              "The selected model is unavailable for the dedicated review. Select an available reviewer and retry.",
          });
        const launchArgs = resolveCodexLaunchArgs(effectiveConfig.launchArgs, effectiveEnvironment);
        const reasoningEffort =
          (fellBack
            ? undefined
            : getModelSelectionStringOptionValue(modelSelection, "reasoningEffort")) ??
          DEFAULT_TEXT_GENERATION_REASONING_EFFORT;
        const serviceTier =
          resolved || fellBack ? undefined : getCodexServiceTierOptionValue(modelSelection);
        const binary = effectiveConfig.binaryPath || "codex";
        const env = {
          ...codexAppServerEnvironment(effectiveEnvironment),
          ...(effectiveConfig.homePath
            ? {
                CODEX_HOME: expandHomePath(
                  effectiveConfig.homePath,
                  yield* HostProcess.HomeDirectory,
                ),
              }
            : {}),
        };
        if (collectDiagnostics) {
          diagnostics.phase = "cli_probe";
          yield* report();
          const version = yield* probeCodexCliVersion({
            binaryPath: binary,
            cwd,
            environment: env,
          });
          if (version !== null && version.length <= 80) diagnostics.cliVersion = version;
          diagnostics.phase = "mcp_list";
          yield* report();
        }
        const enabledMcpServers = yield* listEnabledMcpServers({
          operation,
          binary,
          cwd,
          env,
          launchArgs: codexMcpListLaunchArgs(launchArgs),
        }).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              if (collectDiagnostics) diagnostics.failure = "mcp_list";
            }),
          ),
        );
        const mcpServersOff = codexMcpServersOff(enabledMcpServers);
        const execLaunchArgs = codexExecLaunchArgs(launchArgs);
        // A user's daybreak=true fails models without Daybreak. Strict config rejects the key
        // before Codex 0.161. Probe the executable because discovery may predate a CLI replacement.
        // Unknown versions leave the key unset.
        const strictConfig = execLaunchArgs.includes("--strict-config");
        const strictConfigVersion = strictConfig
          ? yield* probeCodexCliVersion({ binaryPath: binary, cwd, environment: env })
          : null;
        const disableDaybreak =
          !strictConfig ||
          (strictConfigVersion != null &&
            parseSemver(strictConfigVersion) !== null &&
            compareSemverVersions(strictConfigVersion, "0.161.0") >= 0);
        // A launch-arg mcp_servers={...} table replaces ours and can re-enable dotted names.
        const launchArgsSetMcpTable = execLaunchArgs.some((arg) => /\bmcp_servers\s*=/.test(arg));
        if (evidence) {
          const { runCodexReview } = yield* Effect.tryPromise({
            try: () => import("./CodexReviewRunner.ts"),
            catch: (cause) =>
              new TextGenerationError({
                operation,
                detail: "Could not load the dedicated review runtime.",
                cause,
              }),
          });
          diagnostics.phase = "investigation";
          yield* report();
          const response = yield* runCodexReview({
            binaryPath: binary,
            environment: env,
            args: [
              ...(mcpServersOff ? ["--config", mcpServersOff] : []),
              ...execLaunchArgs,
              ...CODEX_NO_PLUGIN_ARGS,
              ...(mcpServersOff && launchArgsSetMcpTable ? ["--config", mcpServersOff] : []),
              ...codexMcpServerOffFlags(enabledMcpServers),
              ...(disableDaybreak ? ["--config", "daybreak=false"] : []),
              ...(serviceTier ? ["--config", `service_tier="${serviceTier}"`] : []),
            ],
            model,
            effort: reasoningEffort,
            prompt,
            outputSchema: yield* decodeJson(toJsonSchemaObject(outputSchemaJson)).pipe(
              Effect.mapError(
                (cause) =>
                  new TextGenerationError({
                    operation,
                    detail: "Could not encode the review output schema.",
                    cause,
                  }),
              ),
            ),
            evidence,
            onEvent: () => {
              diagnostics.eventsObserved = Math.min(1_000_000, diagnostics.eventsObserved + 1);
            },
          });
          diagnostics.evidence = { protocol: "v1", ...(yield* evidence.statistics) };
          yield* fileSystem.writeFileString(outputPath, response).pipe(
            Effect.mapError(
              (cause) =>
                new TextGenerationError({
                  operation,
                  detail: "Could not collect the dedicated review result.",
                  cause,
                }),
            ),
          );
          return;
        }
        const spawnCommand = yield* resolveSpawnCommand(
          binary,
          [
            "exec",
            // Before launch args: a later table would replace servers their -c flags define.
            ...(mcpServersOff ? ["--config", mcpServersOff] : []),
            ...execLaunchArgs,
            // A user's MCP server could act on the text-generation prompt.
            ...CODEX_NO_PLUGIN_ARGS,
            ...(mcpServersOff && launchArgsSetMcpTable ? ["--config", mcpServersOff] : []),
            // After launch args, so a launch arg's enabled=true cannot turn a server back on.
            ...codexMcpServerOffFlags(enabledMcpServers),
            "--ephemeral",
            ...(collectDiagnostics ? ["--json"] : []),
            ...codexThreadSourceArgs(snapshot, operation),
            "--skip-git-repo-check",
            "-s",
            "read-only",
            "--config",
            'approval_policy="never"',
            "--model",
            model,
            "--config",
            `model_reasoning_effort="${reasoningEffort}"`,
            // Current Codex gives hooks precedence over the historical codex_hooks alias.
            "--config",
            "features.codex_hooks=false",
            "--config",
            "features.hooks=false",
            ...(disableDaybreak ? ["--config", "daybreak=false"] : []),
            ...(serviceTier ? ["--config", `service_tier="${serviceTier}"`] : []),
            "--output-schema",
            schemaPath,
            "--output-last-message",
            outputPath,
            ...imagePaths.flatMap((imagePath) => ["--image", imagePath]),
            "-",
          ],
          { env: effectiveEnvironment },
        );
        const command = ChildProcess.make(spawnCommand.command, spawnCommand.args, {
          env,
          cwd,
          shell: spawnCommand.shell,
          stdin: {
            stream: Stream.encodeText(Stream.make(prompt)),
          },
          forceKillAfter: "1 second",
        });

        diagnostics.phase = "investigation";
        yield* report();
        const child = yield* commandSpawner.spawn(command).pipe(
          Effect.mapError((cause) => {
            diagnostics.failure = "spawn";
            return normalizeCliError(
              "codex",
              operation,
              cause,
              "Failed to spawn Codex CLI process",
            );
          }),
        );

        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            collectDiagnostics
              ? consumeDiagnosticEvents(child.stdout, diagnostics).pipe(
                  Effect.mapError((cause) =>
                    normalizeCliError(
                      "codex",
                      operation,
                      cause,
                      "Failed to collect process output",
                    ),
                  ),
                  Effect.as(""),
                )
              : readStreamAsString(operation, child.stdout),
            collectDiagnostics
              ? child.stderr.pipe(
                  Stream.runDrain,
                  Effect.mapError((cause) =>
                    normalizeCliError(
                      "codex",
                      operation,
                      cause,
                      "Failed to collect process output",
                    ),
                  ),
                  Effect.as(""),
                )
              : readStreamAsString(operation, child.stderr),
            child.exitCode.pipe(
              Effect.mapError((cause) =>
                normalizeCliError("codex", operation, cause, "Failed to read Codex CLI exit code"),
              ),
            ),
          ],
          { concurrency: "unbounded" },
        );

        if (exitCode !== 0) {
          diagnostics.failure = "cli_exit";
          const stderrDetail = stderr.trim();
          const stdoutDetail = stdout.trim();
          const detail = stderrDetail.length > 0 ? stderrDetail : stdoutDetail;
          return yield* new TextGenerationError({
            operation,
            detail:
              detail.length > 0
                ? `Codex CLI command failed: ${detail}`
                : `Codex CLI command failed with code ${exitCode}.`,
          });
        }
      });

      const cleanup = Effect.all([removeTempFileDir(schemaPath), removeTempFileDir(outputPath)], {
        concurrency: "unbounded",
      }).pipe(Effect.asVoid);

      return yield* Effect.gen(function* () {
        yield* runCodexCommand().pipe(
          Effect.scoped,
          Effect.timeoutOption(investigate?.timeoutMs ?? CODEX_TIMEOUT_MS),
          Effect.flatMap(
            Option.match({
              onNone: () => {
                diagnostics.failure = "timeout";
                diagnostics.eventsTruncated = true;
                return Effect.fail(
                  new TextGenerationError({ operation, detail: "Codex CLI request timed out." }),
                );
              },
              onSome: () => Effect.void,
            }),
          ),
        );

        const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(outputSchemaJson));
        diagnostics.phase = "output";
        yield* report();

        return yield* fileSystem.readFileString(outputPath).pipe(
          Effect.mapError(
            (cause) =>
              new TextGenerationError({
                operation,
                detail: "Failed to read Codex output file.",
                cause,
              }),
          ),
          Effect.flatMap(decodeOutput),
          Effect.catchTags({
            SchemaError: (cause) => {
              diagnostics.failure = "invalid_output";
              return Effect.fail(
                new TextGenerationError({
                  operation,
                  detail: "Codex returned invalid structured output.",
                  cause,
                }),
              );
            },
          }),
        );
      }).pipe(Effect.ensuring(cleanup));
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          diagnostics.failure = "interrupted";
          diagnostics.eventsTruncated = true;
        }),
      ),
      Effect.ensuring(Effect.suspend(report)),
    );
  });

  return TextGenerationOperations.fromRunner("CodexTextGeneration", runCodexJson, {
    supportsLocalReview: true,
    enforcesOutputSchema: true,
  });
});
