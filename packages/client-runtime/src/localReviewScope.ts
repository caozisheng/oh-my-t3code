export const parseLocalReviewExcludedPaths = (value: string): ReadonlyArray<string> => [
  ...new Set(
    value
      .split("\n")
      .map((entry) => entry.trim().replace(/\/+$/, ""))
      .filter(Boolean),
  ),
];
