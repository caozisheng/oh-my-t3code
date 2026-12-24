import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveLocalReviewModelSelection } from "@t3tools/shared/serverSettings";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { LocalReviewPolicy } from "@t3tools/contracts/localReview";
import { useGT } from "gt-react-native";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";
import { ListActionRow as SettingsActionRow } from "../../../components/ui/ListActionRow";
import * as Dialog from "../../../components/ui/Dialog";
import { LocalReviewModelPicker } from "../../review/LocalReviewModelPicker";
import { Button } from "../../../components/ui/Button";

export function LocalReviewSettings({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId;
}) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canWrite = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const settings = config
    ? resolveProjectSettings(config.settings, projectId ?? null).settings
    : undefined;
  const policy = projectId
    ? (settings?.projectSettingsOverrides[projectId]?.localReview ?? settings?.localReview)
    : settings?.localReview;
  if (!policy) return null;
  const save = (change: Partial<LocalReviewPolicy>) => {
    const value = { ...policy, ...change };
    void update({
      environmentId,
      input: {
        patch: projectId
          ? { projectSettingsOverrides: { [projectId]: { localReview: value } } }
          : { localReview: value },
      },
    });
  };
  return (
    <SettingsSection title={gt`Local review`}>
      <LocalReviewModelPicker
        environmentId={environmentId}
        projectId={projectId}
        selection={settings ? resolveLocalReviewModelSelection(settings) : null}
        disabled={!canWrite}
        onSelect={(modelSelection) => save({ modelSelection })}
      />
      {policy.modelSelection ? (
        <Button
          size="compact"
          tone="text"
          label={gt`Reset`}
          disabled={!canWrite}
          onPress={() => save({ modelSelection: null })}
        />
      ) : null}
      <SettingsSwitchRow
        label={gt`Review after completion`}
        value={policy.automatic}
        disabled={!canWrite}
        onValueChange={(automatic) => save({ automatic })}
      />
      <SettingsSwitchRow
        label={gt`Automatically fix findings`}
        value={policy.autoFix}
        disabled={!canWrite}
        onValueChange={(autoFix) => save({ autoFix })}
      />
      <SettingsActionRow
        label={gt`Maximum fix rounds`}
        disabled={!canWrite}
        onPress={() =>
          Dialog.prompt({
            title: gt`Maximum fix rounds`,
            initialValue: String(policy.maxFixRounds),
            confirmText: gt`Save`,
            onConfirm: (value) => {
              const rounds = Number(value);
              if (Number.isInteger(rounds) && rounds >= 1 && rounds <= 10)
                save({ maxFixRounds: rounds });
            },
          })
        }
      />
    </SettingsSection>
  );
}
