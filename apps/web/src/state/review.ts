import { createReviewEnvironmentAtoms } from "@t3tools/client-runtime/state/review";

import { connectionAtomRuntime } from "../connection/runtime";
import { Atom } from "effect/reactivity";

export const localReviewExpandedAtom = Atom.family((key: string) =>
  Atom.make(false).pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`local-review:expanded:${key}`)),
);

export const reviewEnvironment = createReviewEnvironmentAtoms(connectionAtomRuntime);
