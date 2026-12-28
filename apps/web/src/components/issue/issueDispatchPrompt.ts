import { msg, useMessages } from "gt-react";
import { useEffect, useRef } from "react";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";

export const ISSUE_DISPATCH_PROMPT = msg(
  "Read this issue and the discussion, complete the requested work, and summarize the outcome and how you verified it.",
);

export function IssueDraftLanguageSync() {
  const m = useMessages();
  const prompt = m(ISSUE_DISPATCH_PROMPT);
  const previous = useRef(prompt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep untouched suggestions in the persisted draft store in sync with the UI language.
  useEffect(() => {
    const before = previous.current;
    previous.current = prompt;
    if (before === prompt) return;
    const store = useComposerDraftStore.getState();
    for (const id of Object.keys(store.draftThreadsByThreadKey)) {
      const draft = store.draftsByThreadKey[id];
      if (draft?.issue && draft.prompt === before) {
        store.setPrompt(DraftId.make(id), prompt);
      }
    }
  }, [prompt]);
  return null;
}
