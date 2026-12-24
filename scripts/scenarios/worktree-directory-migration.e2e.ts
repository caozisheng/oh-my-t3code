import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { T3_HOME } from "../e2e.config.ts";
import { run } from "./shell.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

test(
  "Changing the worktree directory migrates existing dirty worktrees",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const repository = await t3.project("migration-demo", { "tracked.txt": "initial" });
    const parent = await t3.thread({
      project: repository,
      title: "Main checkout",
      messages: ["Start"],
    });
    const threadId = ThreadId.make("worktree-directory-migration");
    const paths = await runPromise(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const source = path.join(T3_HOME, "worktrees", "migration-demo", "feature");
        const target = path.join(T3_HOME, "relocated-worktrees");
        return { source, target, destination: path.join(target, "migration-demo", "feature") };
      }),
    );
    await runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.makeDirectory(path.dirname(paths.source), { recursive: true });
        yield* run("git", ["worktree", "add", "-b", "migration-feature", paths.source], {
          cwd: repository,
        });
        yield* fs.writeFileString(path.join(paths.source, "tracked.txt"), "uncommitted edit");
        yield* fs.writeFileString(path.join(paths.source, "notes.txt"), "untracked notes");
        const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
        const { thread } = yield* client["orchestration.getThreadProjection"]({
          threadId: ThreadId.make(parent.threadId),
        });
        yield* client["orchestration.dispatchCommand"]({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("worktree-migration-create"),
          threadId,
          projectId: thread.projectId,
          title: "Dirty worktree",
          modelSelection: thread.modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "migration-feature",
          worktreePath: paths.source,
        });
      }).pipe(Effect.scoped),
    );

    await browser.setViewport({ width: 1440, height: 1000 });
    await t3.open("/settings/worktrees");
    const location = screen.getByRole("textbox", "Worktree location", { exact: true });
    await location.waitFor();
    await app.screenshot("before-directory-change");
    await location.fill(paths.target);
    await screen.getByRole("heading", "Creation", { exact: true }).tap();
    await expect(screen.getByText("1 moved, 0 waiting, 0 failed", { exact: true })).toBeVisible();
    await app.screenshot("after-worktree-migration");

    const result = await runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
        const { thread } = yield* client["orchestration.getThreadProjection"]({ threadId });
        return {
          worktreePath: thread.worktreePath,
          branch: thread.branch,
          oldExists: yield* fs.exists(paths.source),
          notes: yield* fs.readFileString(path.join(paths.destination, "notes.txt")),
          tracked: yield* fs.readFileString(path.join(paths.destination, "tracked.txt")),
          git: (yield* run("git", ["rev-parse", "--show-toplevel"], {
            cwd: paths.destination,
          })).stdout.trim(),
        };
      }).pipe(Effect.scoped),
    );
    expect(result).toEqual({
      worktreePath: paths.destination,
      branch: "migration-feature",
      oldExists: false,
      notes: "untracked notes",
      tracked: "uncommitted edit",
      git: paths.destination.replaceAll("\\", "/"),
    });
  },
);
