import type * as Path from "effect/Path";

export function relocatePath(path: Path.Path, source: string, target: string, candidate: string) {
  const relative = path.relative(source, candidate);
  return path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)
    ? null
    : path.join(target, relative);
}
