import { T, useGT } from "gt-react";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { Switch } from "../ui/switch";
import { Input } from "../ui/input";
import { Button } from "../ui/button";
import { useSettingsScope } from "./SettingsScopeContext";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { getTextGenerationModelOptionsByInstance } from "../../modelSelection";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";

export function LocalReviewSettings() {
  const gt = useGT();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const policy = settings.localReview;
  const { environment, target } = useSettingsScope();
  const providersByEnvironment = useEnvironmentProviders();
  const providers =
    (environment ? providersByEnvironment.get(environment.environmentId) : undefined) ??
    EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, target?.projectId ?? null);
  const modelDisabledReason = useScopedModelDisabledReason(settings, entries, true);
  const selection =
    policy.modelSelection ??
    settings.reviewGuideModelSelection ??
    settings.sourceControlWriterModelSelection ??
    settings.textGenerationModelSelection;
  return (
    <SettingsSection title={gt`Local review`}>
      <p className="text-sm text-muted-foreground">
        <T>
          Review designs and local changes before sharing them. Threads can override these defaults.
        </T>
      </p>
      <SettingsRow
        serverScoped
        settingKeys={["localReview"]}
        title={gt`Reviewer model`}
        control={
          <div className="flex items-center gap-2">
            <ProviderModelPicker
              environmentId={environment?.environmentId ?? null}
              activeInstanceId={selection.instanceId}
              model={selection.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={getTextGenerationModelOptionsByInstance(
                settings,
                providers,
                selection.instanceId,
                selection.model,
              )}
              triggerAriaLabel={gt`Reviewer model`}
              getModelDisabledReason={(instanceId, model) =>
                providers.find((entry) => entry.instanceId === instanceId)?.supportsLocalReview ===
                true
                  ? modelDisabledReason(instanceId, model)
                  : gt`This provider cannot review code read-only.`
              }
              onInstanceModelChange={(instanceId, model) =>
                update({ localReview: { ...policy, modelSelection: { instanceId, model } } })
              }
            />
            {policy.modelSelection ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => update({ localReview: { ...policy, modelSelection: null } })}
              >{gt`Reset`}</Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["localReview"]}
        title={gt`Review after completion`}
        control={
          <Switch
            checked={policy.automatic}
            aria-label={gt`Review after completion`}
            onCheckedChange={(automatic) => update({ localReview: { ...policy, automatic } })}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["localReview"]}
        title={gt`Automatically fix findings`}
        control={
          <Switch
            checked={policy.autoFix}
            aria-label={gt`Automatically fix findings`}
            onCheckedChange={(autoFix) => update({ localReview: { ...policy, autoFix } })}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["localReview"]}
        title={gt`Maximum fix rounds`}
        control={
          <Input
            type="number"
            min={1}
            max={10}
            aria-label={gt`Maximum fix rounds`}
            value={policy.maxFixRounds}
            onChange={(event) => {
              const maxFixRounds = Number(event.target.value);
              if (Number.isInteger(maxFixRounds) && maxFixRounds >= 1 && maxFixRounds <= 10)
                update({ localReview: { ...policy, maxFixRounds } });
            }}
          />
        }
      />
    </SettingsSection>
  );
}
