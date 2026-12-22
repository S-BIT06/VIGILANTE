// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkDiff, parseStatus } from "../src/worker/diffGuard.js";
import { assertSafeRef, authFor, commitFile, commitMessage, pushBranch, runGit } from "../src/worker/git.js";
import {
  branchName,
  ensureWorktreeAt,
  installTirionSettings,
  linkNodeModules,
  prepareWorktree,
  pruneStaleWorktrees,
  removeWorktree,
  worktreeName
} from "../src/worker/worktree.js";

const SEED_IDENTITY = ["-c", "user.name=seed", "-c", "user.email=seed@example.test"];
const BOT = { name: "sharik-layla-bot", email: "bot@sharik-layla.local" };
const SOURCE = Array.from({ length: 40 }, (_, i) => `var value${i} = ${i};`).join("\n") + "\n";
const FAKE_TOKEN = "not-a-real-token-for-tests";

/** @type {string} */
let root;
/** @type {string} */
let origin;
/** @type {string} */
let repo;
let counter = 0;

/**
 * @param {string[]} args
 * @param {string} cwd
 * @returns {Promise<string>}
 */
function git(args, cwd) {
  return runGit(args, { cwd });
}

/**
 * Publishes a branch from a seed clone with plain git, the way a person would set up the origin.
 * @param {string} cwd
 * @param {string} branch
 */
function publish(cwd, branch) {
  return git(["push", "origin", branch], cwd);
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "worktree-test-"));
  origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  repo = path.join(root, "clone");
  await git(["init", "--bare", "-b", "main", origin], root);
  await git(["clone", origin, seed], root);
  await git(["checkout", "-b", "main"], seed);
  await mkdir(path.join(seed, "lib"));
  await writeFile(path.join(seed, "lib", "a.js"), SOURCE);
  await writeFile(path.join(seed, "lib", "b.js"), SOURCE);
  await writeFile(path.join(seed, "lib", "c.js"), SOURCE);
  await writeFile(path.join(seed, "lib", "image.bin"), Buffer.from([0, 1, 2, 3, 0, 255]));
  await git(["add", "."], seed);
  await git([...SEED_IDENTITY, "commit", "-m", "seed"], seed);
  await publish(seed, "main");
  await git(["clone", origin, repo], root);
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * A fresh worktree for a new task id, so tests do not share state.
 * @returns {Promise<{ dir: string, branch: string, taskId: number }>}
 */
async function freshWorktree() {
  const taskId = ++counter;
  const created = await prepareWorktree({ repoDir: repo, taskId, ticket: taskId * 10 });
  return { ...created, taskId };
}

describe("worker/worktree prepareWorktree", () => {
  it("creates fix/task-<id>-t<ticket> in .worktrees/ from origin/main", async () => {
    const { dir, branch } = await prepareWorktree({ repoDir: repo, taskId: 100, ticket: 7 });
    assert.equal(branch, "fix/task-100-t7");
    assert.equal(dir, path.join(repo, ".worktrees", "task-100-t7"));
    assert.equal((await git(["rev-parse", "--abbrev-ref", "HEAD"], dir)).trim(), "fix/task-100-t7");
    const originMain = (await git(["rev-parse", "origin/main"], repo)).trim();
    assert.equal((await git(["rev-parse", "HEAD"], dir)).trim(), originMain);
    assert.equal(await readFile(path.join(dir, "lib", "a.js"), "utf8"), SOURCE);
  });

  it("fetches first, so a commit pushed after the clone is the base", async () => {
    const other = path.join(root, "other");
    await git(["clone", origin, other], root);
    await writeFile(path.join(other, "lib", "late.js"), "const late = 1;\n");
    await git(["add", "."], other);
    await git([...SEED_IDENTITY, "commit", "-m", "late"], other);
    await publish(other, "main");

    const { dir } = await prepareWorktree({ repoDir: repo, taskId: 101, ticket: 1 });
    assert.equal(await readFile(path.join(dir, "lib", "late.js"), "utf8"), "const late = 1;\n");
  });

  it("starts from the given commit after a takeover", async () => {
    const first = await prepareWorktree({ repoDir: repo, taskId: 102, ticket: 1 });
    await writeFile(path.join(first.dir, "lib", "a.js"), SOURCE.replace("var value0", "let value0"));
    const commit = await commitFile({ dir: first.dir, file: "lib/a.js", rules: ["S3504"], taskId: 102, ticket: 1, identity: BOT });
    await pushBranch({ dir: first.dir, branch: first.branch });

    const second = await prepareWorktree({ repoDir: repo, taskId: 102, ticket: 2, baseRef: `origin/${first.branch}` });
    assert.equal(second.branch, "fix/task-102-t2");
    assert.equal((await git(["rev-parse", "HEAD"], second.dir)).trim(), commit);
  });

  it("replaces an older worktree of the same name instead of failing", async () => {
    const first = await prepareWorktree({ repoDir: repo, taskId: 103, ticket: 1 });
    await writeFile(path.join(first.dir, "lib", "a.js"), "dirty\n");
    const again = await prepareWorktree({ repoDir: repo, taskId: 103, ticket: 1 });
    assert.equal(again.dir, first.dir);
    assert.equal(await readFile(path.join(again.dir, "lib", "a.js"), "utf8"), SOURCE);
  });

  it("rejects ids and refs that are not what they should be", async () => {
    await assert.rejects(prepareWorktree({ repoDir: repo, taskId: "1; rm", ticket: 1 }), /whole numbers/);
    await assert.rejects(prepareWorktree({ repoDir: repo, taskId: 1, ticket: 1, baseRef: "--upload-pack=x" }), /Unsafe baseRef/);
    assert.equal(worktreeName(5, 6), "task-5-t6");
    assert.equal(branchName("5", "6"), "fix/task-5-t6");
  });

  it("fails with git's message when there is no origin to fetch from", async () => {
    const lonely = path.join(root, "lonely");
    await git(["init", "-b", "main", lonely], root);
    await assert.rejects(prepareWorktree({ repoDir: lonely, taskId: 1, ticket: 1 }), /git fetch failed/);
  });
});

describe("worker/worktree ensureWorktreeAt", () => {
  it("returns the existing worktree when it is at the pushed commit", async () => {
    const { dir, branch } = await prepareWorktree({ repoDir: repo, taskId: 110, ticket: 3 });
    const head = (await git(["rev-parse", "HEAD"], dir)).trim();
    assert.equal(await ensureWorktreeAt({ repoDir: repo, branch, commit: head }), dir);
  });

  it("makes the worktree at the commit when it is gone, or at another commit", async () => {
    const first = await prepareWorktree({ repoDir: repo, taskId: 111, ticket: 4 });
    await writeFile(path.join(first.dir, "lib", "a.js"), SOURCE.replace("var value0", "let value0"));
    const commit = await commitFile({ dir: first.dir, file: "lib/a.js", rules: ["S3504"], taskId: 111, ticket: 4, identity: BOT });
    await pushBranch({ dir: first.dir, branch: first.branch });

    await removeWorktree(first.dir);
    const recreated = await ensureWorktreeAt({ repoDir: repo, branch: first.branch, commit });
    assert.equal(recreated, first.dir);
    assert.equal((await git(["rev-parse", "HEAD"], recreated)).trim(), commit);

    const originMain = (await git(["rev-parse", "origin/main"], repo)).trim();
    await git(["reset", "--hard", originMain], recreated);
    await ensureWorktreeAt({ repoDir: repo, branch: first.branch, commit });
    assert.equal((await git(["rev-parse", "HEAD"], recreated)).trim(), commit);
  });

  it("refuses a branch that is not a task branch", async () => {
    await assert.rejects(ensureWorktreeAt({ repoDir: repo, branch: "main", commit: "a".repeat(40) }), /Not a task branch: main/);
  });
});

describe("worker/worktree node_modules link", () => {
  /** @type {string} */
  let modulesDir;

  before(async () => {
    modulesDir = path.join(repo, "node_modules");
    await mkdir(path.join(modulesDir, "mocha"), { recursive: true });
    await writeFile(path.join(modulesDir, "mocha", "index.js"), "module.exports = 1;\n");
  });

  after(async () => {
    await rm(modulesDir, { recursive: true, force: true });
  });

  it("links the repo's node_modules into a new worktree", async () => {
    const { dir } = await freshWorktree();
    const link = path.join(dir, "node_modules");
    assert.ok((await lstat(link)).isSymbolicLink());
    assert.equal(await realpath(link), await realpath(modulesDir));
    assert.equal(await readFile(path.join(link, "mocha", "index.js"), "utf8"), "module.exports = 1;\n");
  });

  it("keeps the link out of git status, and checkDiff still accepts one changed file", async () => {
    const { dir } = await freshWorktree();
    assert.equal((await git(["status", "--porcelain", "--untracked-files=all"], dir)).trim(), "");
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 30 }), { ok: false, reason: "empty_diff" });
    await writeFile(path.join(dir, "lib", "a.js"), SOURCE.replace("var value0", "let value0"));
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 30 }), { ok: true });
  });

  it("removeWorktree removes the link and leaves the real node_modules alone", async () => {
    const { dir } = await freshWorktree();
    await removeWorktree(dir);
    await assert.rejects(stat(dir));
    assert.equal(await readFile(path.join(modulesDir, "mocha", "index.js"), "utf8"), "module.exports = 1;\n");
  });

  it("removeWorktree falls back to deleting the folder and still spares the target", async () => {
    const { dir } = await freshWorktree();
    await rm(path.join(dir, ".git"));
    await removeWorktree(dir);
    await assert.rejects(stat(dir));
    assert.equal(await readFile(path.join(modulesDir, "mocha", "index.js"), "utf8"), "module.exports = 1;\n");
  });

  it("linkNodeModules does nothing when the repo has none, and can run twice", async () => {
    const { dir } = await freshWorktree();
    assert.equal(await linkNodeModules({ repoDir: repo, dir }), true);
    assert.equal(await linkNodeModules({ repoDir: path.join(root, "no-such-repo"), dir }), false);
  });

  it("does not make a link in a worktree when the repo has no node_modules", async () => {
    await rm(modulesDir, { recursive: true });
    const { dir } = await freshWorktree();
    await assert.rejects(lstat(path.join(dir, "node_modules")));
    await mkdir(path.join(modulesDir, "mocha"), { recursive: true });
    await writeFile(path.join(modulesDir, "mocha", "index.js"), "module.exports = 1;\n");
  });
});

describe("worker/worktree remove and prune", () => {
  it("removeWorktree deletes the folder and git forgets it", async () => {
    const { dir } = await freshWorktree();
    await removeWorktree(dir);
    await assert.rejects(stat(dir));
    assert.doesNotMatch(await git(["worktree", "list"], repo), new RegExp(path.basename(dir)));
  });

  it("removeWorktree refuses a folder that is not a task worktree", async () => {
    await assert.rejects(removeWorktree(path.join(repo, "lib")), /Not a task worktree/);
    await assert.rejects(removeWorktree(path.join(repo, ".worktrees", "target")), /Not a task worktree/);
  });

  it("pruneStaleWorktrees removes an orphan folder and a worktree without a live claim, and keeps the rest", async () => {
    const live = await freshWorktree();
    const stale = await freshWorktree();
    const orphan = path.join(repo, ".worktrees", "task-900-t900");
    await mkdir(orphan, { recursive: true });
    await writeFile(path.join(orphan, "leftover.txt"), "left behind by a crash");
    const unrelated = path.join(repo, ".worktrees", "target");
    await mkdir(unrelated, { recursive: true });

    const removed = await pruneStaleWorktrees(repo, [path.basename(live.dir)]);

    assert.ok(removed.includes("task-900-t900"));
    assert.ok(removed.includes(path.basename(stale.dir)));
    assert.ok(!removed.includes(path.basename(live.dir)));
    await assert.rejects(stat(orphan));
    await assert.rejects(stat(stale.dir));
    assert.ok((await stat(live.dir)).isDirectory());
    assert.ok((await stat(unrelated)).isDirectory());
    await rm(unrelated, { recursive: true });
  });

  it("pruneStaleWorktrees runs git worktree prune for worktrees whose folder is already gone", async () => {
    const { dir } = await freshWorktree();
    await rm(dir, { recursive: true });
    assert.match(await git(["worktree", "list"], repo), new RegExp(path.basename(dir)));
    await pruneStaleWorktrees(repo);
    assert.doesNotMatch(await git(["worktree", "list"], repo), new RegExp(path.basename(dir)));
  });

  it("pruneStaleWorktrees does nothing when there is no .worktrees folder", async () => {
    const bare = path.join(root, "no-worktrees");
    await git(["init", "-b", "main", bare], root);
    assert.deepEqual(await pruneStaleWorktrees(bare), []);
  });
});

describe("worker/diffGuard checkDiff", () => {
  it("accepts one modified file within the limit", async () => {
    const { dir } = await freshWorktree();
    await writeFile(path.join(dir, "lib", "a.js"), SOURCE.replace("var value0", "let value0"));
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 30 }), { ok: true });
  });

  it("rejects an empty diff", async () => {
    const { dir } = await freshWorktree();
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 30 }), { ok: false, reason: "empty_diff" });
  });

  it("rejects an edit that was undone before the check", async () => {
    const { dir } = await freshWorktree();
    await writeFile(path.join(dir, "lib", "a.js"), "changed\n");
    await writeFile(path.join(dir, "lib", "a.js"), SOURCE);
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 30 }), { ok: false, reason: "empty_diff" });
  });

  it("rejects a second changed file", async () => {
    const { dir } = await freshWorktree();
    await writeFile(path.join(dir, "lib", "a.js"), SOURCE.replace("var value0", "let value0"));
    await writeFile(path.join(dir, "lib", "b.js"), SOURCE.replace("var value1", "let value1"));
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 30 }), { ok: false, reason: "other_file" });
  });

  it("rejects a change to a different file than the task's", async () => {
    const { dir } = await freshWorktree();
    await writeFile(path.join(dir, "lib", "b.js"), SOURCE.replace("var value1", "let value1"));
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 30 }), { ok: false, reason: "other_file" });
  });

  it("rejects a new file, untracked or staged", async () => {
    const { dir } = await freshWorktree();
    await writeFile(path.join(dir, "lib", "new.js"), "const x = 1;\n");
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 30 }), { ok: false, reason: "new_file" });
    await git(["add", "lib/new.js"], dir);
    assert.deepEqual(await checkDiff({ dir, file: "lib/new.js", maxLines: 30 }), { ok: false, reason: "new_file" });
  });

  it("rejects a deleted file", async () => {
    const { dir } = await freshWorktree();
    await rm(path.join(dir, "lib", "a.js"));
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 30 }), { ok: false, reason: "deleted_file" });
  });

  it("rejects a renamed file, staged or not", async () => {
    const staged = await freshWorktree();
    await git(["mv", "lib/a.js", "lib/renamed.js"], staged.dir);
    assert.deepEqual(await checkDiff({ dir: staged.dir, file: "lib/a.js", maxLines: 30 }), { ok: false, reason: "renamed_file" });

    const plain = await freshWorktree();
    await rename(path.join(plain.dir, "lib", "a.js"), path.join(plain.dir, "lib", "renamed.js"));
    assert.equal((await checkDiff({ dir: plain.dir, file: "lib/a.js", maxLines: 30 })).ok, false);
  });

  it("rejects more changed lines than the limit, counting added and removed lines", async () => {
    const { dir } = await freshWorktree();
    const edited = SOURCE.split("\n").map((line, i) => (i < 16 ? line.replace("var", "let") : line)).join("\n");
    await writeFile(path.join(dir, "lib", "a.js"), edited);
    // 16 lines replaced = 16 added + 16 removed = 32
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 30 }), { ok: false, reason: "too_many_lines" });
    assert.deepEqual(await checkDiff({ dir, file: "lib/a.js", maxLines: 32 }), { ok: true });
  });

  it("rejects a binary change", async () => {
    const { dir } = await freshWorktree();
    await writeFile(path.join(dir, "lib", "image.bin"), Buffer.from([9, 8, 7, 0, 1]));
    assert.deepEqual(await checkDiff({ dir, file: "lib/image.bin", maxLines: 30 }), { ok: false, reason: "binary_change" });
  });

  it("rejects a file in a new folder, and accepts a ./-style path for the task file", async () => {
    const { dir } = await freshWorktree();
    await mkdir(path.join(dir, "extra"));
    await writeFile(path.join(dir, "extra", "x.js"), "1\n");
    assert.equal((await checkDiff({ dir, file: "lib/a.js", maxLines: 30 })).ok, false);
    await rm(path.join(dir, "extra"), { recursive: true });
    await writeFile(path.join(dir, "lib", "a.js"), SOURCE.replace("var value0", "let value0"));
    assert.deepEqual(await checkDiff({ dir, file: "./lib/a.js", maxLines: 30 }), { ok: true });
  });

  it("parseStatus skips the old path that follows a rename", () => {
    assert.deepEqual(parseStatus("R  new.js\0old.js\0 M other.js\0"), [
      { code: "R ", path: "new.js" },
      { code: " M", path: "other.js" }
    ]);
    assert.deepEqual(parseStatus(""), []);
  });
});

describe("worker/git commit and push", () => {
  it("installTirionSettings copies the file into the worktree without making it a change", async () => {
    const { dir } = await freshWorktree();
    const settings = path.join(root, "settings.toml");
    await writeFile(settings, "[permissions]\n");
    await installTirionSettings({ dir, settingsPath: settings });
    await installTirionSettings({ dir, settingsPath: settings });
    assert.equal(await readFile(path.join(dir, "tirion-settings.toml"), "utf8"), "[permissions]\n");
    assert.equal((await git(["status", "--porcelain"], dir)).trim(), "");
  });

  it("installTirionSettings and the node_modules link are both excluded, once each", async () => {
    const { dir } = await freshWorktree();
    const settings = path.join(root, "settings2.toml");
    await writeFile(settings, "[permissions]\n");
    await installTirionSettings({ dir, settingsPath: settings });
    const exclude = path.resolve(dir, (await git(["rev-parse", "--git-path", "info/exclude"], dir)).trim());
    const lines = (await readFile(exclude, "utf8")).split("\n");
    assert.equal(lines.filter((line) => line === "/node_modules").length, 1);
    assert.equal(lines.filter((line) => line === "/tirion-settings.toml").length, 1);
  });

  it("commits as the bot with the exact message, and pushes to a local origin with no token in the URL", async () => {
    const { dir, branch } = await freshWorktree();
    await writeFile(path.join(dir, "lib", "a.js"), SOURCE.replace("var value0", "let value0"));
    const sha = await commitFile({
      dir,
      file: "lib/a.js",
      rules: ["S7773", "S3504", "S3504"],
      taskId: 77,
      ticket: 12,
      identity: BOT
    });

    assert.match(sha, /^[0-9a-f]{40}$/);
    assert.equal((await git(["log", "-1", "--format=%s"], dir)).trim(), "fix(sonar): S3504, S7773 in lib/a.js [task 77, ticket 12]");
    assert.equal((await git(["log", "-1", "--format=%an <%ae>"], dir)).trim(), "sharik-layla-bot <bot@sharik-layla.local>");
    assert.equal((await git(["log", "-1", "--format=%cn <%ce>"], dir)).trim(), "sharik-layla-bot <bot@sharik-layla.local>");

    await pushBranch({ dir, branch, token: FAKE_TOKEN });
    assert.equal((await git(["rev-parse", branch], origin)).trim(), sha);

    const remoteUrl = (await git(["remote", "get-url", "origin"], dir)).trim();
    assert.equal(remoteUrl, origin);
    assert.ok(!remoteUrl.includes(FAKE_TOKEN));
    assert.ok(!(await readFile(path.join(repo, ".git", "config"), "utf8")).includes(FAKE_TOKEN));
  });

  it("never forces: a branch that is not a fast-forward is refused", async () => {
    const { dir, branch } = await freshWorktree();
    await writeFile(path.join(dir, "lib", "b.js"), SOURCE.replace("var value0", "let value0"));
    await commitFile({ dir, file: "lib/b.js", rules: ["S3504"], taskId: 1, ticket: 1, identity: BOT });
    await pushBranch({ dir, branch });
    await git(["reset", "--hard", "origin/main"], dir);
    await writeFile(path.join(dir, "lib", "c.js"), SOURCE.replace("var value0", "let value0"));
    await commitFile({ dir, file: "lib/c.js", rules: ["S3504"], taskId: 1, ticket: 1, identity: BOT });
    await assert.rejects(pushBranch({ dir, branch }), /git push failed/);
  });

  it("gives git the token only through GH_TOKEN and a credential helper", () => {
    const auth = authFor(FAKE_TOKEN);
    assert.deepEqual(auth.env, { GH_TOKEN: FAKE_TOKEN });
    assert.ok(auth.args.every((arg) => !arg.includes(FAKE_TOKEN)));
    assert.ok(auth.args.some((arg) => arg.startsWith("credential.helper=!")));
    assert.deepEqual(authFor(undefined), { args: [], env: {} });
  });

  it("masks the token if git echoes it in an error", async () => {
    const token = "ghp_" + "a".repeat(36);
    await assert.rejects(
      runGit(["clone", `file:///definitely/not/here/${token}`, path.join(root, "never")], { env: { GH_TOKEN: token } }),
      (error) => error instanceof Error && !error.message.includes(token)
    );
  });

  it("refuses refs that could be read as options", async () => {
    assert.throws(() => assertSafeRef("branch", "--force"), /Unsafe branch/);
    await assert.rejects(pushBranch({ dir: repo, branch: "-f" }), /Unsafe branch/);
    await assert.rejects(pushBranch({ dir: repo, branch: "fix/x", remote: "--mirror" }), /Unsafe remote/);
    assert.equal(commitMessage({ rules: ["S1"], file: "f.js", taskId: 1, ticket: 2 }), "fix(sonar): S1 in f.js [task 1, ticket 2]");
  });
});
