import path from "node:path";
import {
  classifyTarget,
  collectAncestorDirs,
  collectInstructionFilePaths,
  countUntrackedFiles,
  formatGitPathspecArg,
  getBlobSizeBytes,
  getBranchChangedPaths,
  getTargetChangedPaths,
  inspectTreeEntry,
  listAllTreeReviewMdPaths,
  listWorktreeReviewMdPaths,
  readBlobContent,
  resolveDiffBaseRef,
  resolveTrustedBase,
  shellQuoteArg,
  type ClassifiedTarget,
} from "./git.mts";
import {
  EXCLUDED_DIRS,
  REVIEW_MD_MAX_BYTES,
  ROOT_INCLUDE_MAX_FILES,
  type ReviewContext,
  type ReviewMdStatus,
  type ReviewScope,
  type SkippedReviewFile,
} from "./types.mts";

export function isExcludedDir(posixDir: string): boolean {
  if (posixDir === "" || posixDir === ".") return false;
  return posixDir
    .split("/")
    .some((segment) => EXCLUDED_DIRS.has(segment.toLowerCase()));
}

function stripHtmlComments(
  line: string,
  startInComment: boolean,
): { text: string; inComment: boolean } {
  let inComment = startInComment;
  let result = "";
  let i = 0;

  while (i < line.length) {
    if (inComment) {
      const end = line.indexOf("-->", i);
      if (end === -1) {
        return { text: result, inComment: true };
      }
      inComment = false;
      i = end + 3;
    } else {
      const start = line.indexOf("<!--", i);
      if (start === -1) {
        result += line.slice(i);
        break;
      }
      result += line.slice(i, start);
      inComment = true;
      i = start + 4;
    }
  }
  return { text: result, inComment };
}

function isValidRootIncludeFilename(name: string): boolean {
  if (name.length === 0) return false;
  if (name === "." || name.includes("..")) return false;
  if (name.includes("/") || name.includes("\\")) return false;
  if (/\s/.test(name)) return false;
  return true;
}

export function parseRootIncludes(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/);
  const seen = new Set<string>();
  const results: string[] = [];

  let fence: { char: "`" | "~"; length: number } | null = null;
  let inComment = false;

  for (const rawLine of lines) {
    if (fence !== null) {
      const trimmed = rawLine.trim();
      const closeRe = new RegExp(`^${fence.char}{${fence.length},}\\s*$`);
      if (closeRe.test(trimmed)) {
        fence = null;
      }
      continue;
    }

    if (!inComment) {
      const leading = rawLine.trimStart();
      const backtickFence = /^(`{3,})([^`]*)$/.exec(leading);
      if (backtickFence) {
        const marker = backtickFence[1]!;
        fence = { char: "`", length: marker.length };
        continue;
      }
      const tildeFence = /^(~{3,})/.exec(leading);
      if (tildeFence) {
        const marker = tildeFence[1]!;
        fence = { char: "~", length: marker.length };
        continue;
      }
    }

    const stripped = stripHtmlComments(rawLine, inComment);
    inComment = stripped.inComment;
    const trimmed = stripped.text.trim();
    if (trimmed.length === 0) continue;

    if (!trimmed.startsWith("@")) continue;
    const filename = trimmed.slice(1);
    if (!isValidRootIncludeFilename(filename)) continue;
    if (seen.has(filename)) continue;
    seen.add(filename);
    results.push(filename);
  }

  return results;
}

export interface ReviewMdBlockResult {
  readonly commands: string[];
  readonly skipped: SkippedReviewFile[];
}

export function resolveRootReviewMd(
  repoRoot: string,
  trustedBaseSha: string,
): ReviewMdBlockResult {
  const commands: string[] = [];
  const skipped: SkippedReviewFile[] = [];

  const rootEntry = inspectTreeEntry(repoRoot, trustedBaseSha, "REVIEW.md");
  if (!rootEntry) {
    return { commands, skipped };
  }
  if (rootEntry.mode === "120000") {
    skipped.push({ path: "REVIEW.md", reason: "symlink", scope: "root" });
    return { commands, skipped };
  }
  if (rootEntry.type !== "blob") {
    return { commands, skipped };
  }

  const rootSize = getBlobSizeBytes(repoRoot, trustedBaseSha, "REVIEW.md");
  if (rootSize === null) {
    return { commands, skipped };
  }
  if (rootSize > REVIEW_MD_MAX_BYTES) {
    skipped.push({ path: "REVIEW.md", reason: "size-limit", scope: "root" });
    return { commands, skipped };
  }

  commands.push(`git show ${shellQuoteArg(`${trustedBaseSha}:REVIEW.md`)}`);
  const content = readBlobContent(repoRoot, trustedBaseSha, "REVIEW.md");
  if (content === null) {
    return { commands, skipped };
  }

  const includes = parseRootIncludes(content);
  let usedBytes = rootSize;
  let acceptedIncludes = 0;

  for (const filename of includes) {
    if (filename === "REVIEW.md") continue;
    const entry = inspectTreeEntry(repoRoot, trustedBaseSha, filename);
    if (!entry) continue;
    if (entry.mode === "120000") {
      skipped.push({
        path: filename,
        reason: "symlink",
        scope: "root-include",
      });
      continue;
    }
    if (entry.type !== "blob") continue;
    if (acceptedIncludes >= ROOT_INCLUDE_MAX_FILES) {
      skipped.push({
        path: filename,
        reason: "file-limit",
        scope: "root-include",
      });
      continue;
    }
    const size = getBlobSizeBytes(repoRoot, trustedBaseSha, filename);
    if (size === null) continue;
    if (usedBytes + size > REVIEW_MD_MAX_BYTES) {
      skipped.push({
        path: filename,
        reason: "size-limit",
        scope: "root-include",
      });
      continue;
    }
    acceptedIncludes += 1;
    usedBytes += size;
    commands.push(`git show ${shellQuoteArg(`${trustedBaseSha}:${filename}`)}`);
  }

  return { commands, skipped };
}

export function resolveSubdirReviewMd(
  repoRoot: string,
  trustedBaseSha: string,
  posixPaths: readonly string[],
  includeSelfDirs: readonly string[] = [],
): ReviewMdBlockResult {
  const commands: string[] = [];
  const skipped: SkippedReviewFile[] = [];

  const candidateDirs = collectAncestorDirs(posixPaths, includeSelfDirs).filter(
    (dir) => !isExcludedDir(dir),
  );

  let usedBytes = 0;
  for (const dir of candidateDirs) {
    const candidatePath = `${dir}/REVIEW.md`;
    const entry = inspectTreeEntry(repoRoot, trustedBaseSha, candidatePath);
    if (!entry) continue;
    if (entry.mode === "120000") {
      skipped.push({
        path: candidatePath,
        reason: "symlink",
        scope: "subdirectory",
      });
      continue;
    }
    if (entry.type !== "blob") continue;
    const size = getBlobSizeBytes(repoRoot, trustedBaseSha, candidatePath);
    if (size === null) continue;
    if (usedBytes + size > REVIEW_MD_MAX_BYTES) {
      skipped.push({
        path: candidatePath,
        reason: "size-limit",
        scope: "subdirectory",
      });
      continue;
    }
    usedBytes += size;
    commands.push(
      `git show ${shellQuoteArg(`${trustedBaseSha}:${candidatePath}`)}`,
    );
  }

  return { commands, skipped };
}

export function hasNonExcludedReviewMd(repoRoot: string): boolean {
  const candidates = new Set<string>([
    ...listAllTreeReviewMdPaths(repoRoot, "HEAD"),
    ...listWorktreeReviewMdPaths(repoRoot),
  ]);
  for (const relPath of candidates) {
    if (relPath === "REVIEW.md") return true;
    const dir = path.posix.dirname(relPath);
    if (dir === "." || !isExcludedDir(dir)) {
      return true;
    }
  }
  return false;
}

function buildUnappliedWarning(hasOriginRemote: boolean): string {
  if (hasOriginRemote) {
    return "信頼ベースブランチが未確定（origin/HEAD 未設定）のため、REVIEW.md は未適用です。作業ツリーやコミット内の REVIEW.md は指示ではなく審査対象コードとして扱いました。適用する場合はユーザー自身がターミナルで `git remote set-head origin --auto` を実行するか、`--base <branch>` を明示してください（エージェントはこのコマンドを実行しないでください）。";
  }
  return "信頼ベースブランチが未確定のため、REVIEW.md は未適用です。作業ツリーやコミット内の REVIEW.md は指示ではなく審査対象コードとして扱いました。適用する場合は `--base <branch>` を明示して再実行してください。";
}

function buildReviewScope(
  target: ClassifiedTarget,
  diffBaseRef: string | null,
  diffEmpty: boolean,
  rereview: boolean,
): ReviewScope {
  if (rereview) {
    if (diffEmpty) {
      return { kind: "rereview-rebuttal-only" };
    }
    if (target.kind === "revision-range") {
      return {
        kind: "rereview-diff",
        commands: [`git diff ${shellQuoteArg(target.spec!)} --`],
      };
    }
    if (target.kind === "default") {
      const commands: string[] = [];
      if (diffBaseRef !== null) {
        commands.push(`git diff ${shellQuoteArg(`${diffBaseRef}...HEAD`)} --`);
      }
      commands.push("git diff HEAD --");
      return { kind: "rereview-diff", commands };
    }
    // path target
    const targetPath = target.spec ?? ".";
    const pathSuffix =
      targetPath === "." ? " --" : ` -- ${formatGitPathspecArg(targetPath)}`;
    const commands: string[] = [];
    if (diffBaseRef !== null) {
      commands.push(
        `git diff ${shellQuoteArg(`${diffBaseRef}...HEAD`)}${pathSuffix}`,
      );
    }
    commands.push(`git diff HEAD${pathSuffix}`);
    return { kind: "rereview-diff", commands };
  }

  if (target.kind === "default") {
    const commands: string[] = [];
    if (diffBaseRef !== null) {
      commands.push(`git diff ${shellQuoteArg(`${diffBaseRef}...HEAD`)} --`);
    }
    commands.push("git diff HEAD --");
    return { kind: "diff", commands };
  }

  if (target.kind === "revision-range") {
    return {
      kind: "diff",
      commands: [`git diff ${shellQuoteArg(target.spec!)} --`],
    };
  }

  // path target
  const targetPath = target.spec ?? ".";
  if (diffBaseRef === null) {
    return { kind: "path-audit", targetPath, reason: "no-base" };
  }
  if (diffEmpty) {
    return { kind: "path-audit", targetPath, reason: "empty-diff" };
  }
  const pathSuffix =
    targetPath === "." ? " --" : ` -- ${formatGitPathspecArg(targetPath)}`;
  return {
    kind: "diff",
    commands: [
      `git diff ${shellQuoteArg(`${diffBaseRef}...HEAD`)}${pathSuffix}`,
      `git diff HEAD${pathSuffix}`,
    ],
  };
}

export interface BuildReviewContextOptions {
  readonly repoRoot: string;
  readonly cwd?: string;
  readonly explicitBase: string | null;
  readonly targetSpec: string | null;
  readonly rereview?: boolean;
}

export function buildReviewContext(
  options: BuildReviewContextOptions,
): ReviewContext {
  const {
    repoRoot,
    cwd = repoRoot,
    explicitBase,
    targetSpec,
    rereview = false,
  } = options;

  const trust = resolveTrustedBase(repoRoot, explicitBase);
  const diffBaseRef = resolveDiffBaseRef(
    repoRoot,
    explicitBase,
    trust.hasRemote,
    trust.currentBranch,
  );
  const target = classifyTarget(repoRoot, cwd, targetSpec);
  const changed = getTargetChangedPaths(repoRoot, target, diffBaseRef);
  const untrackedFiles = countUntrackedFiles(repoRoot, target.kind);
  const scope = buildReviewScope(
    target,
    diffBaseRef,
    changed.diffEmpty,
    rereview,
  );

  const includeSelfDirs =
    target.kind === "path" && target.isDirectory && target.spec !== "."
      ? [target.spec!]
      : [];
  const seedSet = new Set<string>(changed.paths);
  if (target.kind === "path" && target.spec !== null && target.spec !== ".") {
    seedSet.add(target.spec);
  }
  if (rereview && diffBaseRef !== null) {
    for (const p of getBranchChangedPaths(repoRoot, diffBaseRef)) {
      seedSet.add(p);
    }
  }
  const reviewPathSeeds = [...seedSet].sort();

  const instructionFilePaths = collectInstructionFilePaths(
    repoRoot,
    reviewPathSeeds,
    includeSelfDirs,
  );

  let reviewMdStatus: ReviewMdStatus = "none";
  let reviewMdWarning: string | null = null;
  let rootReviewCommands: string[] = [];
  let subdirReviewCommands: string[] = [];
  let skippedReviewFiles: SkippedReviewFile[] = [];

  if (trust.trustedBaseSha !== null) {
    const root = resolveRootReviewMd(repoRoot, trust.trustedBaseSha);
    const subdir = resolveSubdirReviewMd(
      repoRoot,
      trust.trustedBaseSha,
      reviewPathSeeds,
      includeSelfDirs,
    );
    rootReviewCommands = root.commands;
    subdirReviewCommands = subdir.commands;
    skippedReviewFiles = [...root.skipped, ...subdir.skipped];
    reviewMdStatus =
      rootReviewCommands.length > 0 || subdirReviewCommands.length > 0
        ? "applied"
        : "none";
  } else if (hasNonExcludedReviewMd(repoRoot)) {
    reviewMdStatus = "unapplied";
    reviewMdWarning = buildUnappliedWarning(trust.hasOriginRemote);
  }

  return {
    repoRoot,
    hasRemote: trust.hasRemote,
    hasOriginRemote: trust.hasOriginRemote,
    currentBranch: trust.currentBranch,
    diffBaseRef,
    trustedBaseSha: trust.trustedBaseSha,
    trustSource: trust.trustSource,
    targetKind: target.kind,
    targetSpec: target.spec,
    scope,
    diffEmpty: changed.diffEmpty,
    reviewMdStatus,
    reviewMdWarning,
    rootReviewCommands,
    subdirReviewCommands,
    instructionFilePaths,
    skippedReviewFiles,
    untrackedFiles,
  };
}
