import { useAtomValue } from "@effect/atom-react";
import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  currentPlanTask,
  currentTaskSubstep,
  findLatestTaskList,
  taskIsCompleted,
} from "@t3tools/shared/taskPlan";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { environmentThreadDetails } from "../../state/threads";

const STATUS = {
  pending: msg({ context: "task step that has not started" })`Pending`,
  running: msg("Running"),
  completed: msg("Completed"),
};

export function ThreadTasks({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const plan = useAtomValue(environmentThreadDetails.threadAtom(threadRef), (thread) =>
    findLatestTaskList(thread?.projection ?? null),
  );
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  if (plan === null) return null;
  const done = plan.steps.filter(taskIsCompleted).length;
  const current = currentPlanTask(plan.steps);
  const currentStep = current && currentTaskSubstep(current);

  return (
    <View className="mx-3 my-1 rounded-xl border border-border bg-card-alt">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          expanded
            ? gt`Collapse tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
            : gt`Expand tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
        }
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        className="min-h-11 flex-row items-center gap-2 px-3 py-2"
      >
        <Text className="font-t3-medium text-sm text-foreground">{gt`Todo`}</Text>
        <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-muted-foreground">
          {currentStep?.text ?? current?.text ?? gt`All done`}
        </Text>
        <Text className="text-xs text-muted-foreground">
          {done}/{plan.steps.length}
        </Text>
        <SymbolView name={expanded ? "chevron.down" : "chevron.right"} size={12} />
      </Pressable>
      {expanded ? (
        <View className="gap-1 px-3 pb-3">
          {plan.steps.map((step) => (
            <TaskRow key={step.id} step={step} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function TaskRow({ step }: { readonly step: OrchestrationV2PlanStep }) {
  const [expanded, setExpanded] = useState(false);
  const m = useMessages();
  const children = step.substeps;
  const current = currentTaskSubstep(step);
  return (
    <View>
      {children?.length ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={step.text}
            accessibilityState={{ expanded }}
            onPress={() => setExpanded((value) => !value)}
            className="min-h-11 flex-row items-center gap-2 py-1"
          >
            <Text className="min-w-0 flex-1 text-sm text-foreground">{step.text}</Text>
            <Text className="text-xs text-muted-foreground">
              {children.filter((child) => child.status === "completed").length}/{children.length}
            </Text>
            <SymbolView name={expanded ? "chevron.down" : "chevron.right"} size={12} />
          </Pressable>
          {!expanded && current ? (
            <Text className="pb-1 pl-3 text-xs text-muted-foreground">{current.text}</Text>
          ) : null}
          {expanded ? (
            <View className="ml-1 gap-1 border-l border-border pl-3">
              {children.map((child) => (
                <TaskRow key={child.id} step={child} />
              ))}
            </View>
          ) : null}
        </>
      ) : (
        <Text className="py-1 text-sm text-foreground">
          {step.status === "completed" ? "✓" : step.status === "running" ? "◉" : "○"} {step.text}
          {" · "}
          {m(STATUS[step.status])}
        </Text>
      )}
      {step.result ? (
        <Text className="pb-1 text-xs text-muted-foreground">{step.result}</Text>
      ) : null}
    </View>
  );
}
