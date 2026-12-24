import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorktreeMigrationReport } from "@t3tools/contracts/settings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";

const reportsAtom = environmentAtomList("worktree-migration-reports", (environmentId) =>
  serverEnvironment.worktreeMigrationReport({ environmentId, input: {} }),
);
const permissionsAtom = environmentAtomList(
  "worktree-migration-permissions",
  serverEnvironment.runWorktreeMigration.permissionAtom,
);

function MigrationResult({
  environmentId,
  report,
  label,
  allowed,
}: {
  environmentId: EnvironmentId;
  report: WorktreeMigrationReport;
  label: string;
  allowed: boolean;
}) {
  const gt = useGT();
  const run = useAtomCommand(serverEnvironment.runWorktreeMigration);
  const [pending, setPending] = useState(false);
  const moved = report.entries.filter((entry) => entry.outcome === "migrated").length;
  const waiting = report.entries.filter((entry) => entry.outcome === "pending").length;
  const failed = report.entries.filter((entry) => entry.outcome === "failed").length;
  const retry = async () => {
    if (pending) return;
    setPending(true);
    const result = await run({ environmentId, input: {} });
    setPending(false);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result))
      toastManager.add({
        type: "error",
        title: gt`Could not retry worktree migration`,
        description: String(squashAtomCommandFailure(result)),
      });
  };
  return (
    <SettingsRow
      title={
        label === "" ? gt`Worktree migration` : gt`Worktree migration on ${{ machine: label }}`
      }
      status={gt`${{ moved }} moved, ${{ waiting }} waiting, ${{ failed }} failed`}
      description={
        <span className="block space-y-2">
          {report.entries
            .filter((entry) => entry.outcome !== "migrated")
            .map((entry) => (
              <span key={entry.source} className="block">
                <code className="block break-all">
                  {entry.source} → {entry.target}
                </code>
                <span>{entry.reason}</span>
              </span>
            ))}
        </span>
      }
      control={
        failed > 0 || waiting > 0 ? (
          <Button variant="outline" size="sm" disabled={!allowed || pending} onClick={retry}>
            <T>Retry migration</T>
          </Button>
        ) : undefined
      }
    />
  );
}

export function WorktreeMigrationStatus() {
  const { connectedEnvironments } = useSettingsScope();
  const supported = connectedEnvironments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.worktreeMigration === true,
  );
  const key = environmentIdsKey(supported.map((environment) => environment.environmentId));
  const reports = useAtomValue(reportsAtom(key));
  const permissions = useAtomValue(permissionsAtom(key));
  return (
    <>
      {supported.map((environment, index) => {
        const result = reports[index]!;
        if (result._tag !== "Success" || result.value.entries.length === 0) return null;
        return (
          <MigrationResult
            key={environment.environmentId}
            environmentId={environment.environmentId}
            report={result.value}
            allowed={permissions[index]!}
            label={
              supported.length > 1
                ? settingsScopeEnvironmentLabel(environment, connectedEnvironments)
                : ""
            }
          />
        );
      })}
    </>
  );
}
