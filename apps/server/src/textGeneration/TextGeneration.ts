import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { TextGenerationError } from "@t3tools/contracts/git";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ServerProvider,
} from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  textGeneratorForSelection,
  type ServerSettings as ServerSettingsShape,
} from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { codexModelFamily, readCustomModelEntries } from "@t3tools/shared/model";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { fallbackTextGenerationModelSelection } from "@t3tools/shared/serverSettings";
import * as ServerSettings from "../serverSettings.ts";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as ThreadTitleLinks from "./ThreadTitleLinks.ts";
import * as TextGenerators from "./TextGenerators.ts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";

export type {
  BranchNameGenerationInput,
  BranchNameGenerationResult,
  CommitMessageGenerationInput,
  CommitMessageGenerationResult,
  PrContentGenerationInput,
  PrContentGenerationResult,
  ReviewGuideGenerationInput,
  ReviewGuideGenerationResult,
  ThreadTitleGenerationInput,
  ThreadTitleGenerationResult,
  TranscriptionPostProcessingInput,
  TranscriptionPostProcessingResult,
} from "@t3tools/provider-core/server/textGeneration";

export class TextGeneration extends Context.Service<TextGeneration, ProviderTextGeneration>()(
  "t3/textGeneration/TextGeneration",
) {}

type TextGenerationOp =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateReviewGuide"
  | "generateLocalReview"
  | "generateTranscriptionPostProcessing";

interface GenerateOptions {
  readonly fallbackSelections?: ReadonlyArray<ModelSelection> | undefined;
  readonly retryTransient?: boolean | undefined;
  readonly admissionTimeout?: `${number} ${Duration.Unit}` | undefined;
}

const MAX_RUNTIME_FALLBACK_ATTEMPTS = 2;
const TRANSIENT_RETRY_DELAY = "2 seconds";
const TIMEOUT_FAILURE_DETAIL = /\btimed out\b|^Timed out after /iu;
const PERMANENT_FAILURE_DETAIL =
  /\b(?:40[13]|forbidden|unauthori[sz]ed|quota|usage limit|no available channel|not supported|unsupported|invalid api key)\b/iu;
const TRANSIENT_FAILURE_DETAIL =
  /\b(?:high demand|temporary|overloaded|50[234]|429|rate limit|econnreset|etimedout|eai_again|socket hang up|reconnecting)\b|could not list its mcp servers/iu;

const isTimeoutFailure = (error: TextGenerationError): boolean =>
  TIMEOUT_FAILURE_DETAIL.test(error.detail);

const isTransientFailure = (error: TextGenerationError): boolean =>
  !isTimeoutFailure(error) &&
  !PERMANENT_FAILURE_DETAIL.test(error.detail) &&
  TRANSIENT_FAILURE_DETAIL.test(error.detail);

const selectionKey = (instanceId: ProviderInstanceId, model: string): string =>
  `${instanceId}\0${model}`;

function hasConfiguredCustomModel(
  settings: ServerSettingsShape,
  instanceId: ProviderInstanceId,
  model: string,
): boolean {
  const config = settings.providerInstances[instanceId]?.config as
    | { readonly customModels?: unknown }
    | undefined;
  return readCustomModelEntries(config?.customModels).some((entry) => entry.slug === model);
}

// Codex maps an unlisted requested slug to its catalog default; track both to avoid re-running a failed model.
function effectiveDispatchedModel(
  selection: ModelSelection,
  provider: ServerProvider | undefined,
  settings: ServerSettingsShape,
): string {
  if (provider?.driver !== "codex" || provider.models.length === 0) {
    return selection.model;
  }
  const listed = provider.models.filter((candidate) => !candidate.isCustom);
  const requestedFamily = codexModelFamily(selection.model);
  const matched =
    provider.models.find((candidate) => candidate.slug === selection.model)?.slug ??
    (hasConfiguredCustomModel(settings, selection.instanceId, selection.model)
      ? selection.model
      : undefined) ??
    listed.find((candidate) => codexModelFamily(candidate.slug) === requestedFamily)?.slug;
  return (
    matched ??
    listed.find((candidate) => candidate.isDefault)?.slug ??
    listed.find((candidate) => !candidate.isLegacy)?.slug ??
    listed[0]?.slug ??
    selection.model
  );
}

const resolveInstance = (
  registry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  operation: TextGenerationOp,
  instanceId: ProviderInstanceId,
): Effect.Effect<ProviderInstance["textGeneration"], TextGenerationError> =>
  registry.getInstance(instanceId).pipe(
    Effect.flatMap((instance) =>
      instance
        ? Effect.succeed(instance.textGeneration)
        : Effect.fail(
            new TextGenerationError({
              operation,
              detail: `No provider instance registered for id '${instanceId}'.`,
            }),
          ),
    ),
  );

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const sourceControl = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const generate = Effect.fn("TextGeneration.generate")(function* <A>(
    operation: TextGenerationOp,
    initialSelection: ModelSelection,
    projectId: ProjectId | null | undefined,
    invoke: (
      service: ProviderTextGeneration,
      modelSelection: ModelSelection,
    ) => Effect.Effect<A, TextGenerationError>,
    options?: GenerateOptions,
  ) {
    let cachedSettings: ServerSettingsShape | undefined;
    const readSettings = Effect.fnUntraced(function* () {
      if (cachedSettings !== undefined) return cachedSettings;
      cachedSettings = yield* serverSettings.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Could not read fallback model settings.",
              cause,
            }),
        ),
      );
      return cachedSettings;
    });

    const invokeProviderSelection = (candidate: ModelSelection) => {
      const call = resolveInstance(registry, operation, candidate.instanceId).pipe(
        Effect.flatMap((service) => invoke(service, candidate)),
      );
      if (options?.admissionTimeout === undefined) {
        return installationGate.execute(candidate.instanceId, call);
      }
      return Effect.gen(function* () {
        // The provider starts its own limit only once the installation gate lets the call in.
        const admitted = yield* Deferred.make<void>();
        const admissionTimeout = Deferred.await(admitted).pipe(
          TextGenerationOperations.timeoutResponse({
            operation,
            responseTimeout: options.admissionTimeout,
          }),
          Effect.andThen(Effect.never),
        );
        return yield* installationGate
          .execute(
            candidate.instanceId,
            Deferred.succeed(admitted, undefined).pipe(Effect.andThen(call)),
          )
          .pipe(Effect.raceFirst(admissionTimeout));
      });
    };

    const invokeCandidate = (
      candidate: ModelSelection,
      runner: TextGenerationOperations.Runner | undefined,
    ) =>
      runner !== undefined && operation !== "generateReviewGuide"
        ? invoke(TextGenerationOperations.fromRunner("TextGenerator", runner), candidate)
        : invokeProviderSelection(candidate);

    const recoverFromFailure = Effect.fnUntraced(function* (
      attemptedSelection: ModelSelection,
      attemptedRunner: TextGenerationOperations.Runner | undefined,
      primaryError: TextGenerationError,
      loadedSnapshots?: ReadonlyArray<ServerProvider>,
    ) {
      if (operation === "generateReviewGuide" || isTimeoutFailure(primaryError)) {
        return yield* primaryError;
      }
      const settings = yield* readSettings().pipe(Effect.mapError(() => primaryError));
      const snapshots =
        loadedSnapshots ??
        (yield* Effect.flatMap(registry.listInstances, (instances) =>
          Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot),
        ));
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const tried = new Set<string>();
      const markTried = (candidate: ModelSelection) => {
        tried.add(selectionKey(candidate.instanceId, candidate.model));
        const provider = snapshots.find((entry) => entry.instanceId === candidate.instanceId);
        tried.add(
          selectionKey(
            candidate.instanceId,
            effectiveDispatchedModel(candidate, provider, settings),
          ),
        );
      };
      const hasTried = (candidate: ModelSelection): boolean => {
        if (tried.has(selectionKey(candidate.instanceId, candidate.model))) return true;
        const provider = snapshots.find((entry) => entry.instanceId === candidate.instanceId);
        return tried.has(
          selectionKey(
            candidate.instanceId,
            effectiveDispatchedModel(candidate, provider, settings),
          ),
        );
      };
      markTried(initialSelection);
      markTried(attemptedSelection);

      const isReadyProvider = (provider: ServerProvider | undefined): provider is ServerProvider =>
        provider?.enabled === true &&
        resolveProjectProviderInstanceEnabled(settings, projectId ?? null, provider.instanceId) &&
        provider.installed &&
        provider.auth.status !== "unauthenticated" &&
        provider.status !== "error" &&
        isProviderAvailable(provider) &&
        isProviderTextGenerationCapable(provider);

      const isReadyProviderModel = (instanceId: ProviderInstanceId, model: string): boolean => {
        const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
        return (
          isReadyProvider(provider) &&
          provider.models.find((candidate) => candidate.slug === model)?.supportsTextGeneration !==
            false &&
          !exhaustedUsageWindow(provider, now, model)
        );
      };

      const isModelOfferedBySnapshot = (provider: ServerProvider, model: string): boolean =>
        provider.models.length === 0 ||
        provider.models.some((candidate) => candidate.slug === model) ||
        hasConfiguredCustomModel(settings, provider.instanceId, model);

      const pickSnapshotModel = (provider: ServerProvider): ModelSelection | undefined => {
        if (!isReadyProvider(provider) || provider.models.length === 0) return undefined;
        const eligible = provider.models.filter(
          (candidate) =>
            candidate.supportsTextGeneration !== false &&
            !exhaustedUsageWindow(provider, now, candidate.slug) &&
            !hasTried({ instanceId: provider.instanceId, model: candidate.slug }),
        );
        const chosen =
          eligible.find((candidate) => candidate.isDefault) ??
          eligible.find((candidate) => !candidate.isLegacy && !candidate.isCustom) ??
          eligible[0];
        return chosen === undefined
          ? undefined
          : { instanceId: provider.instanceId, model: chosen.slug };
      };

      const resolveCandidate = Effect.fnUntraced(function* (candidate: ModelSelection) {
        if (hasTried(candidate)) return undefined;
        const runner = yield* textGenerators.runner(candidate.instanceId);
        if (runner !== undefined) {
          return textGeneratorForSelection(settings, candidate.instanceId)?.enabled !== false &&
            resolveProjectProviderInstanceEnabled(settings, projectId ?? null, candidate.instanceId)
            ? { selection: candidate, runner }
            : undefined;
        }
        return isReadyProviderModel(candidate.instanceId, candidate.model)
          ? { selection: candidate, runner: undefined }
          : undefined;
      });

      const nextFallbackCandidate = Effect.fnUntraced(function* () {
        for (const explicit of [
          ...(options?.fallbackSelections ?? []),
          settings.textGenerationModelSelection,
        ]) {
          const resolved = yield* resolveCandidate(explicit);
          if (resolved !== undefined) return resolved;
        }
        const otherInstance = fallbackTextGenerationModelSelection(
          settings.providerInstances,
          (instanceId, _driver, model) =>
            instanceId !== attemptedSelection.instanceId &&
            instanceId !== initialSelection.instanceId &&
            !hasTried({ instanceId, model }) &&
            isReadyProviderModel(instanceId, model),
          { defaultModelSelection: settings.defaultModelSelection },
        );
        if (otherInstance !== null) {
          return { selection: otherInstance, runner: undefined };
        }
        for (const provider of snapshots) {
          if (
            provider.instanceId === attemptedSelection.instanceId ||
            provider.instanceId === initialSelection.instanceId
          ) {
            continue;
          }
          const fromSnapshot = pickSnapshotModel(provider);
          if (fromSnapshot !== undefined) {
            return { selection: fromSnapshot, runner: undefined };
          }
        }
        const sameInstance = fallbackTextGenerationModelSelection(
          settings.providerInstances,
          (instanceId, _driver, model) => {
            if (
              instanceId !== attemptedSelection.instanceId &&
              instanceId !== initialSelection.instanceId
            ) {
              return false;
            }
            const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
            return (
              provider !== undefined &&
              isModelOfferedBySnapshot(provider, model) &&
              !hasTried({ instanceId, model }) &&
              isReadyProviderModel(instanceId, model)
            );
          },
          { defaultModelSelection: settings.defaultModelSelection },
        );
        if (sameInstance !== null) {
          return { selection: sameInstance, runner: undefined };
        }
        for (const instanceId of [attemptedSelection.instanceId, initialSelection.instanceId]) {
          const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
          const fromSnapshot = provider === undefined ? undefined : pickSnapshotModel(provider);
          if (fromSnapshot !== undefined) {
            return { selection: fromSnapshot, runner: undefined };
          }
        }
        return undefined;
      });

      for (let attempt = 0; attempt < MAX_RUNTIME_FALLBACK_ATTEMPTS; attempt++) {
        const next = yield* nextFallbackCandidate();
        if (next === undefined) break;
        markTried(next.selection);
        const result = yield* invokeCandidate(next.selection, next.runner).pipe(Effect.result);
        if (result._tag === "Success") return result.success;
        if (isTimeoutFailure(result.failure)) return yield* primaryError;
      }

      if (options?.retryTransient === true && isTransientFailure(primaryError)) {
        yield* Effect.sleep(TRANSIENT_RETRY_DELAY);
        return yield* invokeCandidate(attemptedSelection, attemptedRunner);
      }

      return yield* primaryError;
    });

    let selection = initialSelection;
    const textGenerator = yield* textGenerators.runner(selection.instanceId);
    const rejectedId = selection.instanceId;
    if (textGenerator !== undefined && operation !== "generateReviewGuide") {
      return yield* invokeCandidate(selection, textGenerator).pipe(
        Effect.catch((error) => recoverFromFailure(selection, textGenerator, error)),
      );
    }
    const instances = yield* registry.listInstances;
    const snapshots = yield* Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot);
    const investigates = (instanceId: string) =>
      instances.some(
        (instance) => instance.instanceId === instanceId && instance.investigatesCheckout === true,
      );
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const selected = snapshots.find((provider) => provider.instanceId === selection.instanceId);
    const selectedDisabled = selected?.enabled === false;
    // A review guide reaches a text generator or non-investigating agent only through a fallback.
    const cannotInvestigate =
      operation === "generateReviewGuide" &&
      (textGenerator !== undefined ||
        (selected !== undefined && !investigates(selected.instanceId)));
    // Only a failed probe counts: a pending one is also not installed yet.
    const unusable =
      cannotInvestigate ||
      selectedDisabled ||
      (selected?.enabled === true &&
        (!isProviderTextGenerationCapable(selected) ||
          selected.models.find((model) => model.slug === selection.model)
            ?.supportsTextGeneration === false ||
          (selected.status === "error" &&
            (!selected.installed || selected.auth.status === "unauthenticated"))));
    if (unusable || exhaustedUsageWindow(selected, now, selection.model)) {
      const settings = yield* readSettings();
      const rejected = selection;
      const fallbackWhere = (sameInstance: boolean) =>
        fallbackTextGenerationModelSelection(
          settings.providerInstances,
          (instanceId, _driver, model) => {
            const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
            return (
              (sameInstance ? model !== rejected.model : instanceId !== rejected.instanceId) &&
              provider?.enabled === true &&
              resolveProjectProviderInstanceEnabled(settings, projectId ?? null, instanceId) &&
              provider.installed &&
              provider.auth.status !== "unauthenticated" &&
              provider.status !== "error" &&
              isProviderAvailable(provider) &&
              isProviderTextGenerationCapable(provider) &&
              provider.models.find((candidate) => candidate.slug === model)
                ?.supportsTextGeneration !== false &&
              (operation !== "generateReviewGuide" || investigates(instanceId)) &&
              !exhaustedUsageWindow(provider, now, model)
            );
          },
          { defaultModelSelection: settings.defaultModelSelection },
        );
      // Another instance first; the rejected instance's other models only when none qualifies.
      selection = fallbackWhere(false) ?? fallbackWhere(true) ?? selection;
    }
    if (cannotInvestigate && selection.instanceId === rejectedId) {
      return yield* new TextGenerationError({
        operation,
        detail:
          "Review guides need a coding agent that can read the checkout. None is ready. Pick Codex, Claude or Grok Build as the review guide model in Settings → Source control & issues.",
      });
    }
    if (selectedDisabled && selection.instanceId === selected.instanceId) {
      return yield* new TextGenerationError({
        operation,
        detail:
          "No text generation provider is available. Enable a provider that can generate text in Settings → Providers.",
      });
    }
    return yield* invokeProviderSelection(selection).pipe(
      Effect.catch((error) => recoverFromFailure(selection, undefined, error, snapshots)),
    );
  });
  return TextGeneration.of({
    generateLocalReview: Effect.fn("TextGeneration.generateLocalReview")(function* (input) {
      const instance = yield* registry.getInstance(input.modelSelection.instanceId);
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation: "generateLocalReview",
              detail: "Could not read reviewer settings.",
              cause,
            }),
        ),
      );
      if (
        !instance?.enabled ||
        !resolveProjectProviderInstanceEnabled(
          settings,
          input.projectId ?? null,
          input.modelSelection.instanceId,
        ) ||
        instance.textGeneration.supportsLocalReview !== true
      )
        return yield* new TextGenerationError({
          operation: "generateLocalReview",
          detail:
            "The selected provider cannot review a checkout read-only. Choose an enabled reviewer that supports local review.",
        });
      const service = yield* resolveInstance(
        registry,
        "generateLocalReview",
        input.modelSelection.instanceId,
      );
      return yield* installationGate.execute(
        input.modelSelection.instanceId,
        service.generateLocalReview(input),
      );
    }),
    generateCommitMessage: Effect.fn("TextGeneration.generateCommitMessage")(function (input) {
      return generate(
        "generateCommitMessage",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateCommitMessage({ ...input, modelSelection }),
      );
    }),
    generatePrContent: Effect.fn("TextGeneration.generatePrContent")(function (input) {
      return generate(
        "generatePrContent",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generatePrContent({ ...input, modelSelection }),
      );
    }),
    generateBranchName: Effect.fn("TextGeneration.generateBranchName")(function* (input) {
      const { fallbackModelSelections, ...request } = input;
      return yield* generate(
        "generateBranchName",
        request.modelSelection,
        request.projectId,
        (service, modelSelection) => service.generateBranchName({ ...request, modelSelection }),
        {
          fallbackSelections: fallbackModelSelections,
          retryTransient: true,
          admissionTimeout: request.responseTimeout,
        },
      );
    }),
    generateReviewGuide: Effect.fn("TextGeneration.generateReviewGuide")(function (input) {
      return generate(
        "generateReviewGuide",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateReviewGuide({ ...input, modelSelection }),
      );
    }),
    generateTranscriptionPostProcessing: Effect.fn(
      "TextGeneration.generateTranscriptionPostProcessing",
    )(function (input) {
      return generate(
        "generateTranscriptionPostProcessing",
        input.modelSelection,
        null,
        (service, modelSelection) =>
          service.generateTranscriptionPostProcessing({ ...input, modelSelection }),
      );
    }),
    generateThreadTitle: Effect.fn("TextGeneration.generateThreadTitle")(function (input) {
      return generate(
        "generateThreadTitle",
        input.modelSelection,
        input.projectId,
        (textGeneration, modelSelection) =>
          Effect.gen(function* () {
            const linkedContext =
              input.linkedContext ??
              (yield* ThreadTitleLinks.resolveThreadTitleLinks(input).pipe(
                Effect.provideService(
                  SourceControlProviderRegistry.SourceControlProviderRegistry,
                  sourceControl,
                ),
              ));
            return yield* textGeneration.generateThreadTitle({
              ...input,
              linkedContext,
              modelSelection,
            });
          }),
      );
    }),
  });
});

export const layer = Layer.effect(TextGeneration, make).pipe(
  Layer.provideMerge(TextGenerators.layer),
);
