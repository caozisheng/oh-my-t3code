import { useAtomValue } from "@effect/atom-react";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";

export function LocalReviewModelPicker({
  environmentId,
  projectId,
  selection,
  disabled,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | null | undefined;
  readonly selection: ModelSelection | null | undefined;
  readonly disabled?: boolean;
  readonly onSelect: (selection: ModelSelection) => void;
}) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settings = config?.settings;
  const [open, setOpen] = useState(false);
  const [providerId, setProviderId] = useState(selection?.instanceId ?? null);
  return (
    <>
      <Button
        size="compact"
        tone="text"
        disabled={disabled}
        label={gt`Reviewer model: ${{ model: selection?.model ?? "" }}`}
        onPress={() => setOpen(true)}
      />
      <Modal
        visible={open}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setOpen(false)}
      >
        <View className="flex-1 bg-sheet px-5 pt-12">
          <Button label={gt`Close`} tone="text" onPress={() => setOpen(false)} />
          <ScrollView contentContainerClassName="gap-3 pb-12" keyboardShouldPersistTaps="handled">
            {(config?.providers ?? [])
              .filter(
                (provider) =>
                  settings &&
                  provider.enabled &&
                  provider.supportsLocalReview === true &&
                  provider.models.length > 0 &&
                  resolveProjectProviderInstanceEnabled(
                    settings,
                    projectId ?? null,
                    provider.instanceId,
                  ),
              )
              .map((provider) => (
                <View key={provider.instanceId} className="gap-2">
                  <Button
                    label={provider.displayName ?? provider.driver}
                    tone="secondary"
                    onPress={() => setProviderId(provider.instanceId)}
                  />
                  {providerId === provider.instanceId
                    ? provider.models.map((model) => (
                        <Button
                          key={model.slug}
                          label={model.name}
                          tone="text"
                          onPress={() => {
                            onSelect({ instanceId: provider.instanceId, model: model.slug });
                            setOpen(false);
                          }}
                        />
                      ))
                    : null}
                </View>
              ))}
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}
