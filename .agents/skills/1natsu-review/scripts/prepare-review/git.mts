import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import {
  compareByDepthThenAscii,
  PrepareError,
  PROJECT_INSTRUCTION_CANDIDATES,
  TEMP_FILE_PREFIX,
  type TargetKind,
  type TrustSource,
  type UntrackedFilesState,
} from "./types.mts";

export interface GitCommandResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export function runGit(cwd: string, args: readonly string[]): GitCommandResult {
  try {
    const stdout = execFileSync(
      "git",
      ["-c", "core.quotePath=false", ...args],
      {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 32 * 1024 * 1024,
      },
    );
    return { ok: true, stdout, stderr: "" };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      stderr:
        typeof err.stderr === "string" && err.stderr.length > 0
          ? err.stderr
          : (err.message ?? String(error)),
    };
  }
}

function splitNul(raw: string): string[] {
  if (raw.length === 0) return [];
  return raw.split("\0").filter((entry) => entry.length > 0);
}

export function resolveRepoRoot(cwd: string): string {
  const res = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!res.ok) {
    throw new PrepareError(
      "Git リポジトリ内で実行してください（git rev-parse --show-toplevel に失敗しました）。",
    );
  }
  return res.stdout.trim();
}

export function resolveCommitSha(cwd: string, ref: string): string | null {
  if (ref.length === 0 || ref.startsWith("-")) return null;
  const res = runGit(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`,
  ]);
  if (!res.ok) return null;
  const sha = res.stdout.trim();
  return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

const SAFE_SHELL_ARG_RE = /^[A-Za-z0-9_./:@~+-]+$/;
const PATHSPEC_MAGIC_RE = /^:|[?*[\]\\]/;

export function shellQuoteArg(arg: string): string {
  if (arg.length > 0 && SAFE_SHELL_ARG_RE.test(arg) && !arg.startsWith("~")) {
    return arg;
  }
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

export function formatGitPathspecArg(posixPath: string): string {
  const pathspec = PATHSPEC_MAGIC_RE.test(posixPath)
    ? `:(literal)${posixPath}`
    : posixPath;
  return shellQuoteArg(pathspec);
}

function listRemotes(cwd: string): string[] {
  const res = runGit(cwd, ["remote"]);
  if (!res.ok) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function hasAnyRemote(cwd: string): boolean {
  return listRemotes(cwd).length > 0;
}

export function hasOriginRemote(cwd: string): boolean {
  return listRemotes(cwd).includes("origin");
}

export function getCurrentBranch(cwd: string): string | null {
  const res = runGit(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!res.ok) return null;
  const branch = res.stdout.trim();
  return branch.length > 0 ? branch : null;
}

function resolveOriginHeadRef(
  cwd: string,
): { fullRef: string; sha: string } | null {
  const sym = runGit(cwd, [
    "symbolic-ref",
    "--quiet",
    "refs/remotes/origin/HEAD",
  ]);
  if (!sym.ok) return null;
  const fullRef = sym.stdout.trim();
  if (!fullRef.startsWith("refs/remotes/")) return null;
  const sha = resolveCommitSha(cwd, fullRef);
  if (sha === null) return null;
  return { fullRef, sha };
}

function resolveUniqueLocalDefault(
  cwd: string,
  currentBranch: string | null,
): { fullRef: string; name: string; sha: string } | null {
  const candidates: Array<{ fullRef: string; name: string; sha: string }> = [];
  for (const name of ["main", "master"] as const) {
    const fullRef = `refs/heads/${name}`;
    const sha = resolveCommitSha(cwd, fullRef);
    if (sha !== null) {
      candidates.push({ fullRef, name, sha });
    }
  }
  if (candidates.length !== 1) return null;
  const only = candidates[0]!;
  if (currentBranch === only.name) return null;
  return only;
}

function resolveUniqueRemoteDefault(cwd: string): string | null {
  const candidates: string[] = [];
  for (const name of ["origin/main", "origin/master"] as const) {
    const fullRef = `refs/remotes/${name}`;
    const sha = resolveCommitSha(cwd, fullRef);
    if (sha !== null) {
      candidates.push(fullRef);
    }
  }
  return candidates.length === 1 ? candidates[0]! : null;
}

export interface TrustedBaseResolution {
  readonly hasRemote: boolean;
  readonly hasOriginRemote: boolean;
  readonly currentBranch: string | null;
  readonly trustedBaseSha: string | null;
  readonly trustSource: TrustSource;
}

export function resolveTrustedBase(
  repoRoot: string,
  explicitBase: string | null,
): TrustedBaseResolution {
  const remotes = listRemotes(repoRoot);
  const hasRemote = remotes.length > 0;
  const originExists = remotes.includes("origin");
  const currentBranch = getCurrentBranch(repoRoot);

  if (explicitBase !== null) {
    const sha = resolveCommitSha(repoRoot, explicitBase);
    if (sha === null) {
      throw new PrepareError(
        `指定された --base "${explicitBase}" をコミット SHA に解決できませんでした。`,
      );
    }
    return {
      hasRemote,
      hasOriginRemote: originExists,
      currentBranch,
      trustedBaseSha: sha,
      trustSource: "explicit-base",
    };
  }

  if (hasRemote) {
    const originHead = resolveOriginHeadRef(repoRoot);
    if (originHead !== null) {
      return {
        hasRemote,
        hasOriginRemote: originExists,
        currentBranch,
        trustedBaseSha: originHead.sha,
        trustSource: "origin-head",
      };
    }
    return {
      hasRemote,
      hasOriginRemote: originExists,
      currentBranch,
      trustedBaseSha: null,
      trustSource: "untrusted",
    };
  }

  const localDefault = resolveUniqueLocalDefault(repoRoot, currentBranch);
  if (localDefault !== null) {
    return {
      hasRemote,
      hasOriginRemote: originExists,
      currentBranch,
      trustedBaseSha: localDefault.sha,
      trustSource: "local-default",
    };
  }

  return {
    hasRemote,
    hasOriginRemote: originExists,
    currentBranch,
    trustedBaseSha: null,
    trustSource: "untrusted",
  };
}

export function resolveDiffBaseRef(
  repoRoot: string,
  explicitBase: string | null,
  hasRemote: boolean,
  currentBranch: string | null,
): string | null {
  if (explicitBase !== null) {
    return explicitBase;
  }
  if (hasRemote) {
    const originHead = resolveOriginHeadRef(repoRoot);
    if (originHead !== null) return originHead.fullRef;
    const remoteDefault = resolveUniqueRemoteDefault(repoRoot);
    if (remoteDefault !== null) return remoteDefault;
  }
  const localDefault = resolveUniqueLocalDefault(repoRoot, currentBranch);
  return localDefault !== null ? localDefault.fullRef : null;
}

export interface ClassifiedTarget {
  readonly kind: TargetKind;
  readonly spec: string | null;
  readonly isDirectory: boolean;
}

const PR_NUMBER_RE = /^#?[1-9]\d*$/;
const PR_URL_RE =
  /^https?:\/\/\S+\/(?:pull|pulls|merge_requests)\/\d+(?:[/?#].*)?$/i;

function isRevisionRangeSyntax(spec: string): boolean {
  if (spec === ".." || spec === "...") return false;
  if (spec.startsWith("../") || spec.startsWith("./")) return false;
  if (spec.includes("/../") || spec.endsWith("/..")) return false;
  return spec.includes("..");
}

function safeRealpath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isInsideRepoRoot(realRoot: string, targetPath: string): boolean {
  const rel = path.relative(realRoot, targetPath);
  return (
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`) &&
    !rel.startsWith("../") &&
    !rel.startsWith("..\\") &&
    !path.isAbsolute(rel)
  );
}

function assertRealPathInsideRepo(
  realRoot: string,
  abs: string,
  rawSpec: string,
): void {
  let probe = abs;
  while (true) {
    let exists = false;
    try {
      lstatSync(probe);
      exists = true;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw new PrepareError(
          `--target パス "${rawSpec}" の実体を確認できませんでした。`,
        );
      }
    }
    if (exists) {
      let realTarget: string;
      try {
        realTarget = realpathSync(probe);
      } catch {
        throw new PrepareError(
          `--target パス "${rawSpec}" は解決できないシンボリックリンクです。`,
        );
      }
      if (!isInsideRepoRoot(realRoot, realTarget)) {
        throw new PrepareError(
          `--target パス "${rawSpec}" はリポジトリルート外を指しています。`,
        );
      }
      return;
    }
    const parent = path.dirname(probe);
    if (parent === probe) return;
    probe = parent;
  }
}

function normalizeTargetPath(
  repoRoot: string,
  cwd: string,
  rawSpec: string,
): string {
  const realRoot = safeRealpath(repoRoot);
  const realCwd = safeRealpath(cwd);
  const abs = path.resolve(realCwd, rawSpec);
  const rel = path.relative(realRoot, abs);
  if (!isInsideRepoRoot(realRoot, abs)) {
    throw new PrepareError(
      `--target パス "${rawSpec}" はリポジトリルート外を指しています。`,
    );
  }
  assertRealPathInsideRepo(realRoot, abs, rawSpec);
  if (rel === "" || rel === ".") {
    return ".";
  }
  return rel.split(path.sep).join("/");
}

function tryResolveExistingRepoPath(
  repoRoot: string,
  cwd: string,
  trimmed: string,
): ClassifiedTarget | null {
  const posixRel = normalizeTargetPath(repoRoot, cwd, trimmed);
  const absPath = posixRel === "." ? repoRoot : path.join(repoRoot, posixRel);
  let isDirectory = false;
  if (existsSync(absPath)) {
    isDirectory = statSync(absPath).isDirectory();
  } else {
    const treeCheck =
      posixRel === "."
        ? { ok: true, stdout: "040000 tree\n" }
        : runGit(repoRoot, ["ls-tree", "-z", "HEAD", "--", posixRel]);
    if (!treeCheck.ok || treeCheck.stdout.trim().length === 0) {
      return null;
    }
    isDirectory = treeCheck.stdout.startsWith("040000 ");
  }

  return { kind: "path", spec: posixRel, isDirectory };
}

export function classifyTarget(
  repoRoot: string,
  cwd: string,
  targetSpec: string | null,
): ClassifiedTarget {
  if (targetSpec === null) {
    return { kind: "default", spec: null, isDirectory: false };
  }
  const trimmed = targetSpec.trim();
  if (trimmed.length === 0) {
    throw new PrepareError("--target に空文字は指定できません。");
  }
  if (trimmed.startsWith("-")) {
    throw new PrepareError(`--target "${trimmed}" は無効な指定です。`);
  }

  if (PR_NUMBER_RE.test(trimmed) || PR_URL_RE.test(trimmed)) {
    throw new PrepareError(
      "PR 番号や PR URL を直接 --target には指定できません（本スクリプトはローカル git 専用で、外部 CLI やネットワークは使用しません）。作業ツリーを汚さない形でチェックアウト（例: クリーン確認後の gh pr checkout や別 worktree の利用、必要ならユーザー確認）してから再実行してください。",
    );
  }

  if (isRevisionRangeSyntax(trimmed)) {
    const sep = trimmed.includes("...") ? "..." : "..";
    const parts = trimmed.split(sep);
    if (parts.length !== 2) {
      const existing = tryResolveExistingRepoPath(repoRoot, cwd, trimmed);
      if (existing !== null) return existing;
      throw new PrepareError(
        `--target "${trimmed}" を有効な Git revision range として解析できませんでした。`,
      );
    }
    const left = parts[0] === "" ? "HEAD" : parts[0]!;
    const right = parts[1] === "" ? "HEAD" : parts[1]!;
    if (
      resolveCommitSha(repoRoot, left) === null ||
      resolveCommitSha(repoRoot, right) === null
    ) {
      const existing = tryResolveExistingRepoPath(repoRoot, cwd, trimmed);
      if (existing !== null) return existing;
      throw new PrepareError(
        `--target "${trimmed}" のリビジョンを解決できませんでした。`,
      );
    }
    return { kind: "revision-range", spec: trimmed, isDirectory: false };
  }

  const resolved = tryResolveExistingRepoPath(repoRoot, cwd, trimmed);
  if (resolved === null) {
    throw new PrepareError(
      `--target パス "${trimmed}" が作業ツリーにも HEAD にも見つかりません。`,
    );
  }
  return resolved;
}

export function getBranchChangedPaths(
  repoRoot: string,
  diffBaseRef: string,
): string[] {
  const branchDiff = runGit(repoRoot, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    `${diffBaseRef}...HEAD`,
    "--",
  ]);
  if (!branchDiff.ok) {
    throw new PrepareError(
      `差分取得に失敗しました（git diff ${diffBaseRef}...HEAD）: ${branchDiff.stderr.trim()}`,
    );
  }
  const worktreeDiff = runGit(repoRoot, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    "HEAD",
    "--",
  ]);
  if (!worktreeDiff.ok) {
    throw new PrepareError(
      `差分取得に失敗しました（git diff HEAD）: ${worktreeDiff.stderr.trim()}`,
    );
  }
  return [
    ...new Set([
      ...splitNul(branchDiff.stdout),
      ...splitNul(worktreeDiff.stdout),
    ]),
  ].sort();
}

export function getTargetChangedPaths(
  repoRoot: string,
  target: ClassifiedTarget,
  diffBaseRef: string | null,
): { paths: string[]; diffEmpty: boolean } {
  if (target.kind === "default") {
    if (diffBaseRef === null) {
      throw new PrepareError(
        "差分比較ベースを自動解決できませんでした。--base <ref> を明示して再実行してください。",
      );
    }
    const paths = getBranchChangedPaths(repoRoot, diffBaseRef);
    return { paths, diffEmpty: paths.length === 0 };
  }

  if (target.kind === "revision-range") {
    const range = target.spec!;
    const rangeDiff = runGit(repoRoot, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      range,
      "--",
    ]);
    if (!rangeDiff.ok) {
      throw new PrepareError(
        `差分取得に失敗しました（git diff ${range}）: ${rangeDiff.stderr.trim()}`,
      );
    }
    const paths = [...new Set(splitNul(rangeDiff.stdout))].sort();
    return { paths, diffEmpty: paths.length === 0 };
  }

  // path target
  const targetPath = target.spec!;
  const pathspec = targetPath === "." ? [] : [`:(literal)${targetPath}`];
  const unique = new Set<string>();
  if (diffBaseRef !== null) {
    const branchDiff = runGit(repoRoot, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      `${diffBaseRef}...HEAD`,
      "--",
      ...pathspec,
    ]);
    if (!branchDiff.ok) {
      throw new PrepareError(
        `差分取得に失敗しました（git diff ${diffBaseRef}...HEAD -- ${targetPath}）: ${branchDiff.stderr.trim()}`,
      );
    }
    for (const p of splitNul(branchDiff.stdout)) unique.add(p);
  }
  const wtDiff = runGit(repoRoot, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    "HEAD",
    "--",
    ...pathspec,
  ]);
  if (!wtDiff.ok) {
    throw new PrepareError(
      `差分取得に失敗しました（git diff HEAD -- ${targetPath}）: ${wtDiff.stderr.trim()}`,
    );
  }
  for (const p of splitNul(wtDiff.stdout)) unique.add(p);
  const diffPaths = [...unique].sort();
  return { paths: diffPaths, diffEmpty: diffPaths.length === 0 };
}

export function countUntrackedFiles(
  repoRoot: string,
  targetKind: TargetKind,
): UntrackedFilesState {
  if (targetKind !== "default") {
    return { status: "not-applicable" };
  }
  const res = runGit(repoRoot, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  if (!res.ok) {
    throw new PrepareError(
      `未追跡ファイルの取得に失敗しました: ${res.stderr.trim()}`,
    );
  }
  const files = splitNul(res.stdout).filter((relPath) => {
    const base = path.posix.basename(relPath);
    return !base.startsWith(TEMP_FILE_PREFIX);
  });
  if (files.length === 0) {
    return { status: "none" };
  }
  const count = files.length;
  return {
    status: "ignored",
    count,
    notice: `未追跡ファイル ${count} 件はレビュー対象外です（新規ファイルを含める場合は git add でステージしてから再実行してください）。`,
  };
}

export interface TreeEntry {
  readonly mode: string;
  readonly type: string;
  readonly object: string;
  readonly path: string;
}

export function inspectTreeEntry(
  repoRoot: string,
  sha: string,
  posixPath: string,
): TreeEntry | null {
  const res = runGit(repoRoot, ["ls-tree", "-z", sha, "--", posixPath]);
  if (!res.ok) return null;
  for (const record of splitNul(res.stdout)) {
    const tabIdx = record.indexOf("\t");
    if (tabIdx === -1) continue;
    const header = record.slice(0, tabIdx);
    const entryPath = record.slice(tabIdx + 1);
    if (entryPath !== posixPath) continue;
    const [mode, type, object] = header.split(/\s+/);
    if (mode && type && object) {
      return { mode, type, object, path: entryPath };
    }
  }
  return null;
}

export function getBlobSizeBytes(
  repoRoot: string,
  sha: string,
  posixPath: string,
): number | null {
  const res = runGit(repoRoot, ["cat-file", "-s", `${sha}:${posixPath}`]);
  if (!res.ok) return null;
  const parsed = Number.parseInt(res.stdout.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function readBlobContent(
  repoRoot: string,
  sha: string,
  posixPath: string,
): string | null {
  try {
    return execFileSync(
      "git",
      ["-c", "core.quotePath=false", "show", `${sha}:${posixPath}`],
      {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 4 * 1024 * 1024,
      },
    );
  } catch {
    return null;
  }
}

export function listAllTreeReviewMdPaths(
  repoRoot: string,
  ref: string,
): string[] {
  const res = runGit(repoRoot, ["ls-tree", "-r", "--name-only", "-z", ref]);
  if (!res.ok) return [];
  return splitNul(res.stdout).filter(
    (p) => p === "REVIEW.md" || p.endsWith("/REVIEW.md"),
  );
}

export function listWorktreeReviewMdPaths(repoRoot: string): string[] {
  const res = runGit(repoRoot, [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  if (!res.ok) return [];
  return splitNul(res.stdout).filter(
    (p) => p === "REVIEW.md" || p.endsWith("/REVIEW.md"),
  );
}

export function collectAncestorDirs(
  posixPaths: readonly string[],
  includeSelfDirs: readonly string[] = [],
): string[] {
  const dirs = new Set<string>();
  const addAncestors = (dir: string): void => {
    let current = dir;
    while (current.length > 0 && current !== ".") {
      dirs.add(current);
      const slash = current.lastIndexOf("/");
      if (slash === -1) break;
      current = current.slice(0, slash);
    }
  };

  for (const selfDir of includeSelfDirs) {
    if (selfDir !== "" && selfDir !== ".") {
      addAncestors(selfDir);
    }
  }
  for (const p of posixPaths) {
    if (p === "" || p === ".") continue;
    const parent = path.posix.dirname(p);
    if (parent !== "" && parent !== ".") {
      addAncestors(parent);
    }
  }
  return [...dirs].sort(compareByDepthThenAscii);
}

export function collectInstructionFilePaths(
  repoRoot: string,
  posixPaths: readonly string[],
  includeSelfDirs: readonly string[] = [],
): string[] {
  const realRoot = safeRealpath(repoRoot);
  const dirs = ["", ...collectAncestorDirs(posixPaths, includeSelfDirs)];
  const result: string[] = [];

  for (const dir of dirs) {
    const byRealPath = new Map<
      string,
      { relPath: string; isSymlink: boolean }
    >();
    for (const candidate of PROJECT_INSTRUCTION_CANDIDATES) {
      const relPath = dir === "" ? candidate : `${dir}/${candidate}`;
      const absPath = path.join(repoRoot, relPath);
      let isSymlink: boolean;
      try {
        const lstat = lstatSync(absPath);
        isSymlink = lstat.isSymbolicLink();
        const stat = statSync(absPath);
        if (!stat.isFile()) continue;
      } catch {
        continue;
      }
      let real: string;
      try {
        real = realpathSync(absPath);
      } catch {
        continue;
      }
      if (!isInsideRepoRoot(realRoot, real)) {
        continue;
      }
      const existing = byRealPath.get(real);
      if (!existing) {
        byRealPath.set(real, { relPath, isSymlink });
      } else if (existing.isSymlink && !isSymlink) {
        // Prefer the real non-symlink file over an earlier symlink to the same target.
        byRealPath.set(real, { relPath, isSymlink });
      }
    }
    for (const entry of byRealPath.values()) {
      result.push(entry.relPath);
    }
  }

  return result;
}
