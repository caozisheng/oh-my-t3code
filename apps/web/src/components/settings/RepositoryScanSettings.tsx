import {
  REPOSITORY_SCAN_DEPTH_DEFAULT,
  REPOSITORY_SCAN_DEPTH_MAX,
} from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsScopeSubset, useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const depths = Array.from({ length: REPOSITORY_SCAN_DEPTH_MAX }, (_, index) => String(index + 1));

export function RepositoryScanSettings() {
  const gt = useGT();
  const searchable = useSearchableSetting();
  const { connectedEnvironments, environments } = useSettingsScope();
  if (connectedEnvironments.length === 0) return null;
  const supported = connectedEnvironments.filter(
    (environment) =>
      environment.serverConfig?.environment.capabilities.repositoryScanSettings === true,
  );
  if (supported.length === 0) {
    return (
      <SettingsSection id="repository-discovery" title={gt`Repository discovery`}>
        <SettingsRow
          {...searchable("repository-scan-depth")}
          description={gt`This server scans two levels. Add deeper repositories in project settings or list them in a .code-workspace file at the project root.`}
        />
      </SettingsSection>
    );
  }
  const fixed = connectedEnvironments.filter((environment) => !supported.includes(environment));
  const names = (entries: typeof supported) =>
    entries.map((entry) => settingsScopeEnvironmentLabel(entry, environments)).join(", ");
  const description =
    fixed.length > 0
      ? gt`Changes apply only to ${{ targets: names(supported) }}. Scan depth is fixed at 2 on ${{ fixed: names(fixed) }}.`
      : supported.length < environments.length
        ? gt`Changes apply only to ${{ targets: names(supported) }}.`
        : undefined;
  return (
    <SettingsSection
      id="repository-discovery"
      title={gt`Repository discovery`}
      description={description}
    >
      <SettingsScopeSubset environments={supported}>
        <RepositoryScanControls />
      </SettingsScopeSubset>
    </SettingsSection>
  );
}

function RepositoryScanControls() {
  const gt = useGT();
  const searchable = useSearchableSetting();
  const { scope } = useSettingsScope();
  const project = scope.kind === "project" || scope.kind === "checkout";
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["repositoryScanDepth"]);
  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["repositoryScanDepth"]}
        {...searchable("repository-scan-depth")}
        description={gt`Count folders from the project root. A depth of 1 includes direct children. To skip paths, list them in ignoreRepositories in t3.json.`}
        resetAction={
          !project && (mixed || settings.repositoryScanDepth !== REPOSITORY_SCAN_DEPTH_DEFAULT) ? (
            <SettingResetButton
              ariaLabel={gt`Reset repository scan depth`}
              onClick={() => updateSettings({ repositoryScanDepth: REPOSITORY_SCAN_DEPTH_DEFAULT })}
            />
          ) : null
        }
        control={
          <Select
            value={mixed ? null : String(settings.repositoryScanDepth)}
            onValueChange={(value) => {
              if (value && depths.includes(value))
                updateSettings({ repositoryScanDepth: Number(value) });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Git repository scan depth`}>
              <SelectValue>
                {(value: string | null) =>
                  value ?? gt({ context: "values differ across targets" })`Mixed`
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {depths.map((depth) => (
                <SelectItem key={depth} value={depth}>
                  {depth}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["scanNestedRepositories"]}
        {...searchable("scan-nested-repositories")}
        description={gt`Keep looking inside repositories until the depth limit. Linked worktrees and submodules stay with their parent.`}
        control={
          <ScopedSwitch
            settingKeys={["scanNestedRepositories"]}
            checked={settings.scanNestedRepositories}
            onCheckedChange={(checked) => updateSettings({ scanNestedRepositories: checked })}
            aria-label={gt`Scan nested repositories`}
          />
        }
      />
    </>
  );
}
