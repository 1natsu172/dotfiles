import { spawn } from "node:child_process";
import type * as T from "../types.mts";
import {
  DEFAULT_QUERY_TIMEOUT_MS,
  WatcherQueryError,
  parsePrNumber,
  repoSlug,
} from "../types.mts";

export const DEFAULT_COMMAND_TIMEOUT_MS = DEFAULT_QUERY_TIMEOUT_MS;
const KILL_GRACE_MS = 2_000;
export const PR_VIEW_FIELDS =
  "number,url,state,isDraft,mergeable,mergeStateStatus,reviewDecision,headRefOid,headRefName,baseRefName,author,mergedAt,headRepository,headRepositoryOwner";

export type GitHubMergeStateStatus =
  | "BEHIND"
  | "BLOCKED"
  | "CLEAN"
  | "CONFLICTING"
  | "DIRTY"
  | "DRAFT"
  | "HAS_HOOKS"
  | "UNKNOWN"
  | "UNSTABLE";

export type GitHubRollupState =
  "ERROR" | "EXPECTED" | "FAILURE" | "PENDING" | "SUCCESS" | null;

export interface RawReviewThread {
  readonly id: string;
  readonly isResolved: boolean;
  readonly isOutdated: boolean;
  readonly path: string | null;
  readonly line: number | null;
  readonly commentCount: number;
  readonly firstComment: T.ReviewComment | null;
  readonly lastComment: T.ReviewComment | null;
}

export interface ReviewThreadPage {
  readonly threads: readonly RawReviewThread[];
  readonly reviewCount: number;
  readonly issueCommentCount: number;
  readonly endCursor: string | null;
}

export interface CheckRollupPage {
  readonly headRollupState: GitHubRollupState;
  readonly checks: readonly T.Check[];
  readonly endCursor: string | null;
}

export const REVIEW_THREADS_QUERY = `query ReviewThreads($owner:String!,$repo:String!,$pr:Int!,$after:String){
  repository(owner:$owner,name:$repo){pullRequest(number:$pr){
    reviews{totalCount} comments{totalCount}
    reviewThreads(first:100,after:$after){
      pageInfo{hasNextPage endCursor}
      nodes{
        id isResolved isOutdated path line
        comments(first:1){totalCount nodes{body createdAt authorAssociation author{__typename login}}}
        lastComments:comments(last:1){nodes{body createdAt authorAssociation author{__typename login}}}
      }
    }
  }}
}`;

export const CHECK_ROLLUP_QUERY = `query CheckRollup($owner:String!,$repo:String!,$oid:GitObjectID!,$after:String){
  repository(owner:$owner,name:$repo){object(oid:$oid){... on Commit{
    statusCheckRollup{
      state
      contexts(first:100,after:$after){
        pageInfo{hasNextPage endCursor}
        nodes{
          __typename
          ... on CheckRun{name status conclusion detailsUrl title}
          ... on StatusContext{context state description targetUrl}
        }
      }
    }
  }}}
}`;

interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const firstLine = (value: string): string =>
  value.trim().split(/\r?\n/, 1)[0]?.slice(0, 240) ?? "";

const RATE_LIMIT_RE =
  /rate limit|secondary rate limit|abuse detection|http 429|too many requests/i;
const PERMANENT_GH_RE =
  /gh auth login|not logged into any github hosts|bad credentials|authentication failed|requires authentication|token.*expired|http 401\b|http 403\b|http 404\b|resource not accessible|insufficient scopes|required scopes|saml enforcement|no pull requests found|could not resolve to a (?:pullrequest|repository)|not a git repository|none of the git remotes configured|invalid repository|expected the "\[HOST\/\]OWNER\/REPO" format/i;

export const isPermanentGhError = (stderr: string): boolean =>
  !RATE_LIMIT_RE.test(stderr) && PERMANENT_GH_RE.test(stderr);

export function runCommand(
  argv: readonly [string, ...string[]],
  timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const effectiveTimeout = Math.max(1, Math.min(timeoutMs, 2_147_483_647));
    const clearTimers = (): void => {
      clearTimeout(timeoutTimer);
      if (killTimer !== null) clearTimeout(killTimer);
    };
    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* exited */
        }
      }, KILL_GRACE_MS);
      killTimer.unref?.();
      reject(
        new WatcherQueryError({
          kind: "command-timeout",
          retryable: true,
          detail: `${argv.slice(0, 3).join(" ")} timed out after ${effectiveTimeout}ms`,
        }),
      );
    }, effectiveTimeout);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimers();
      if (settled) return;
      settled = true;
      reject(
        new WatcherQueryError({
          kind: "command-spawn",
          retryable: false,
          detail: `failed to spawn ${argv[0]}: ${error.code ?? error.message}`,
        }),
      );
    });
    child.on("close", (code) => {
      clearTimers();
      if (settled) return;
      settled = true;
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new WatcherQueryError({
      kind: "json-parse",
      retryable: true,
      detail: `${label}: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

export async function runJson(
  argv: readonly [string, ...string[]],
  timeoutMs?: number,
): Promise<unknown> {
  const result = await runCommand(argv, timeoutMs);
  if (result.code !== 0) {
    if (result.stdout.trimStart().startsWith("{")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(result.stdout);
      } catch {
        parsed = undefined;
      }
      if (parsed !== undefined) checkGraphQlErrors(parsed);
    }
    throw new WatcherQueryError({
      kind: "command-exit",
      retryable: !isPermanentGhError(result.stderr),
      code: result.code,
      detail:
        firstLine(result.stderr) ||
        `${argv.slice(0, 3).join(" ")} exited ${result.code}`,
    });
  }
  return parseJson(result.stdout, argv.slice(0, 3).join(" "));
}

const raw = (v: unknown): string => {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
};

function missing(path: string, value?: unknown): never {
  throw new WatcherQueryError({
    kind: "missing-key",
    retryable: true,
    detail:
      value === undefined
        ? `missing ${path}`
        : `invalid ${path}: ${raw(value)}`,
    ...(value === undefined ? {} : { rawValue: raw(value) }),
  });
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const record = (v: unknown, path: string): Record<string, unknown> =>
  isRecord(v) ? v : missing(path, v);
const list = (v: unknown, path: string): readonly unknown[] =>
  Array.isArray(v) ? v : missing(path, v);

function at(value: unknown, path: readonly string[]): unknown {
  let cur = value;
  for (const key of path) {
    const obj = record(cur, path.join("."));
    if (!(key in obj)) missing(path.join("."));
    cur = obj[key];
  }
  return cur;
}

const str = (v: unknown, path: string): string =>
  typeof v === "string" ? v : missing(path, v);
const optionalStr = (v: unknown, path: string): string | null =>
  v === null ? null : str(v, path);
const optionalLogin = (v: unknown, path: string): string | null => {
  const s = optionalStr(v, path);
  return s === "" ? null : s;
};
const nonNegativeInt = (v: unknown, path: string): number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0
    ? v
    : missing(path, v);

function enumValue<const V extends readonly string[]>(
  v: unknown,
  values: V,
  path: string,
): V[number] {
  if (typeof v === "string") {
    for (const candidate of values) {
      if (candidate === v) return candidate;
    }
  }
  return missing(path, v);
}

function nullableEnum<const V extends readonly string[]>(
  v: unknown,
  values: V,
  path: string,
): V[number] | null {
  return v === null ? null : enumValue(v, values, path);
}

const MERGE_STATES = [
  "BEHIND",
  "BLOCKED",
  "CLEAN",
  "CONFLICTING",
  "DIRTY",
  "DRAFT",
  "HAS_HOOKS",
  "UNKNOWN",
  "UNSTABLE",
] as const satisfies readonly GitHubMergeStateStatus[];
const ROLLUP_STATES = [
  "ERROR",
  "EXPECTED",
  "FAILURE",
  "PENDING",
  "SUCCESS",
] as const;
const REVIEW_DECISIONS = [
  "APPROVED",
  "CHANGES_REQUESTED",
  "REVIEW_REQUIRED",
] as const;
const PERMANENT_GQL_TYPES = new Set([
  "NOT_FOUND",
  "FORBIDDEN",
  "INSUFFICIENT_SCOPES",
]);

function checkGraphQlErrors(value: unknown): void {
  if (
    !isRecord(value) ||
    !Array.isArray(value.errors) ||
    value.errors.length === 0
  )
    return;
  const messages: string[] = [];
  let permanent = false;
  for (const entry of value.errors) {
    if (!isRecord(entry)) continue;
    const message =
      typeof entry.message === "string" ? entry.message : raw(entry);
    const type = typeof entry.type === "string" ? entry.type : "";
    messages.push(message);
    if (PERMANENT_GQL_TYPES.has(type) && !RATE_LIMIT_RE.test(message))
      permanent = true;
  }
  const detail =
    firstLine(messages.join("; ")) || "GraphQL query returned errors";
  throw new WatcherQueryError({
    kind: "graphql-error",
    retryable: !permanent && !isPermanentGhError(detail),
    detail,
  });
}

export function parsePrUrl(value: string): T.PrContext {
  try {
    const url = new URL(value);
    const parts = url.pathname.split("/").filter(Boolean);
    if (
      url.protocol !== "https:" ||
      !url.hostname ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      parts.length !== 4 ||
      parts[2] !== "pull" ||
      !/^[1-9]\d*$/.test(parts[3])
    ) {
      throw new Error("not a canonical GitHub pull URL");
    }
    return {
      host: url.hostname,
      owner: parts[0],
      repo: parts[1],
      number: parsePrNumber(Number(parts[3]), "PR URL number"),
    };
  } catch (error) {
    throw new WatcherQueryError({
      kind: "invalid-context-url",
      retryable: false,
      rawValue: value,
      detail: `could not infer repository context from PR URL: ${value} (${error instanceof Error ? error.message : String(error)})`,
    });
  }
}

export function normalizeMergeability(
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN",
  mergeStateStatus: GitHubMergeStateStatus,
): T.Mergeability {
  if (
    mergeable === "CONFLICTING" ||
    mergeStateStatus === "DIRTY" ||
    mergeStateStatus === "CONFLICTING"
  ) {
    return "conflicts";
  }
  if (mergeStateStatus === "BEHIND") return "behind";
  if (mergeable === "UNKNOWN" || mergeStateStatus === "UNKNOWN")
    return "computing";
  if (mergeStateStatus === "BLOCKED") return "blocked";
  return "clean";
}

export function normalizeApprovalState(
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null,
): T.ApprovalState {
  switch (reviewDecision) {
    case "APPROVED":
      return "approved";
    case "REVIEW_REQUIRED":
      return "review-required";
    case "CHANGES_REQUESTED":
      return "changes-requested";
    case null:
      return "none";
  }
}

export function normalizeLifecycle(
  state: "OPEN" | "CLOSED" | "MERGED",
  mergedAt: string | null,
): T.PrLifecycle {
  if (state === "MERGED" || mergedAt !== null) return "merged";
  if (state === "CLOSED") return "closed";
  return "open";
}

interface ParsedPullRequest {
  readonly facts: T.PullRequestFacts;
  readonly mergeStateStatus: GitHubMergeStateStatus;
}

function parsePullRequestWithRawState(value: unknown): ParsedPullRequest {
  const object = record(value, "pull request");
  const url = str(object.url, "pull request.url");
  const context = parsePrUrl(url);
  if (
    typeof object.number !== "number" ||
    !Number.isSafeInteger(object.number) ||
    object.number !== context.number
  ) {
    missing("pull request.number", object.number);
  }
  if (typeof object.isDraft !== "boolean")
    missing("pull request.isDraft", object.isDraft);
  const author =
    object.author === null || object.author === undefined
      ? null
      : record(object.author, "pull request.author");
  const state = enumValue(
    object.state,
    ["OPEN", "CLOSED", "MERGED"] as const,
    "pull request.state",
  );
  const mergeable = enumValue(
    object.mergeable,
    ["MERGEABLE", "CONFLICTING", "UNKNOWN"] as const,
    "pull request.mergeable",
  );
  const mergeStateStatus = enumValue(
    object.mergeStateStatus,
    MERGE_STATES,
    "pull request.mergeStateStatus",
  );
  const reviewDecision = nullableEnum(
    object.reviewDecision === "" ? null : object.reviewDecision,
    REVIEW_DECISIONS,
    "pull request.reviewDecision",
  );
  const mergedAt = optionalStr(object.mergedAt, "pull request.mergedAt");
  const rawHeadRepo =
    object.headRepository === null || object.headRepository === undefined
      ? null
      : record(object.headRepository, "pull request.headRepository");
  const rawHeadOwner =
    object.headRepositoryOwner === null ||
    object.headRepositoryOwner === undefined
      ? null
      : record(object.headRepositoryOwner, "pull request.headRepositoryOwner");
  const headRepoName =
    rawHeadRepo === null
      ? null
      : optionalLogin(
          rawHeadRepo.name ?? null,
          "pull request.headRepository.name",
        );
  const headOwnerLogin =
    rawHeadOwner === null
      ? null
      : optionalLogin(
          rawHeadOwner.login ?? null,
          "pull request.headRepositoryOwner.login",
        );
  const headRepo: T.PrRepoRef | null =
    headOwnerLogin !== null && headRepoName !== null
      ? { host: context.host, owner: headOwnerLogin, repo: headRepoName }
      : null;

  return {
    mergeStateStatus,
    facts: {
      context,
      headRepo,
      url,
      lifecycle: normalizeLifecycle(state, mergedAt),
      isDraft: object.isDraft,
      mergeability: normalizeMergeability(mergeable, mergeStateStatus),
      approvalState: normalizeApprovalState(reviewDecision),
      headRefOid: optionalStr(object.headRefOid, "pull request.headRefOid"),
      headRefName: str(object.headRefName, "pull request.headRefName"),
      baseRefName: str(object.baseRefName, "pull request.baseRefName"),
      authorLogin:
        author === null
          ? null
          : optionalLogin(author.login ?? null, "pull request.author.login"),
      mergedAt,
    },
  };
}

export function parsePullRequest(value: unknown): T.PullRequestFacts {
  return parsePullRequestWithRawState(value).facts;
}

export function parseViewerLogin(value: unknown): string | null {
  const object = record(value, "viewer");
  if (!("login" in object) || object.login === null) return null;
  return optionalLogin(object.login, "viewer.login");
}

export function isBotAuthor(
  author: {
    readonly typename: string | null;
    readonly login: string | null;
  } | null,
): boolean {
  if (author === null) return false;
  if (author.typename === "Bot") return true;
  return (
    author.typename !== "User" &&
    author.login !== null &&
    author.login.toLowerCase().endsWith("[bot]")
  );
}

function parseReviewComment(value: unknown): T.ReviewComment {
  const object = record(value, "review comment");
  const author =
    object.author === null
      ? null
      : record(object.author, "review comment.author");
  const typename =
    author === null
      ? null
      : optionalStr(
          author.__typename ?? null,
          "review comment.author.__typename",
        );
  const login =
    author === null
      ? null
      : optionalLogin(author.login ?? null, "review comment.author.login");
  return {
    authorLogin: login,
    authorAssociation: str(
      object.authorAssociation,
      "review comment.authorAssociation",
    ),
    isBot: isBotAuthor(author === null ? null : { typename, login }),
    body: str(object.body, "review comment.body"),
    createdAt: str(object.createdAt, "review comment.createdAt"),
  };
}

function parseEndCursor(pageInfo: unknown, path: string): string | null {
  const page = record(pageInfo, path);
  if (typeof page.hasNextPage !== "boolean")
    missing(`${path}.hasNextPage`, page.hasNextPage);
  const cursor = optionalStr(page.endCursor, `${path}.endCursor`);
  if (page.hasNextPage && !cursor) missing(`${path}.endCursor`, page.endCursor);
  return page.hasNextPage ? cursor : null;
}

export function parseReviewThreadPage(value: unknown): ReviewThreadPage {
  checkGraphQlErrors(value);
  const pr = record(
    at(value, ["data", "repository", "pullRequest"]),
    "pullRequest",
  );
  const reviewCount = nonNegativeInt(
    at(pr, ["reviews", "totalCount"]),
    "pullRequest.reviews.totalCount",
  );
  const issueCommentCount = nonNegativeInt(
    at(pr, ["comments", "totalCount"]),
    "pullRequest.comments.totalCount",
  );
  const reviewThreads = record(pr.reviewThreads, "pullRequest.reviewThreads");
  const threads: RawReviewThread[] = list(
    reviewThreads.nodes,
    "reviewThreads.nodes",
  ).map((node) => {
    const thread = record(node, "review thread");
    if (typeof thread.isResolved !== "boolean") {
      missing("review thread.isResolved", thread.isResolved);
    }
    if (typeof thread.isOutdated !== "boolean") {
      missing("review thread.isOutdated", thread.isOutdated);
    }
    const comments = record(thread.comments, "review thread.comments");
    const firstNodes = list(comments.nodes, "review thread.comments.nodes");
    const lastNodes = list(
      at(thread, ["lastComments", "nodes"]),
      "review thread.lastComments.nodes",
    );
    const firstComment =
      firstNodes.length === 0 ? null : parseReviewComment(firstNodes[0]);
    const lastComment =
      lastNodes.length === 0 ? firstComment : parseReviewComment(lastNodes[0]);
    return {
      id: str(thread.id, "review thread.id"),
      isResolved: thread.isResolved,
      isOutdated: thread.isOutdated,
      path: optionalStr(thread.path, "review thread.path"),
      line:
        thread.line === null
          ? null
          : typeof thread.line === "number" && Number.isSafeInteger(thread.line)
            ? thread.line
            : missing("review thread.line", thread.line),
      commentCount: nonNegativeInt(
        comments.totalCount,
        "review thread.comments.totalCount",
      ),
      firstComment,
      lastComment,
    };
  });
  return {
    threads,
    reviewCount,
    issueCommentCount,
    endCursor: parseEndCursor(reviewThreads.pageInfo, "reviewThreads.pageInfo"),
  };
}

export function buildReviewThreads(
  rawThreads: readonly RawReviewThread[],
  prAuthorLogin: string | null,
): readonly T.ReviewThread[] {
  const normalizedAuthor = prAuthorLogin?.toLowerCase() ?? null;
  return rawThreads
    .filter((t) => !t.isResolved)
    .map((t) => {
      const isBot = t.firstComment?.isBot ?? false;
      const lastLogin = t.lastComment?.authorLogin?.toLowerCase() ?? null;
      const awaitingResolution =
        normalizedAuthor !== null &&
        t.lastComment !== null &&
        !t.lastComment.isBot &&
        lastLogin === normalizedAuthor;
      return {
        id: t.id,
        isOutdated: t.isOutdated,
        path: t.path,
        line: t.line,
        commentCount: t.commentCount,
        firstComment: t.firstComment,
        lastComment: t.lastComment,
        isBot,
        awaitingResolution,
      };
    });
}

export function mapRollupNode(value: unknown): T.Check | null {
  const obj = record(value, "rollup node");
  const typename = str(obj.__typename, "rollup node.__typename");
  if (typename === "CheckRun") {
    const name = str(obj.name, "CheckRun.name");
    const status =
      typeof obj.status === "string" ? obj.status.toUpperCase() : "";
    const conclusion =
      typeof obj.conclusion === "string" ? obj.conclusion.toUpperCase() : "";
    const title = typeof obj.title === "string" ? obj.title : null;
    const link = typeof obj.detailsUrl === "string" ? obj.detailsUrl : "";
    if (status !== "COMPLETED") {
      return {
        kind: "pending",
        name,
        reportedState: status || "PENDING",
        title,
        link,
      };
    }
    if (conclusion === "SUCCESS") {
      return { kind: "passed", name, reportedState: "SUCCESS", title, link };
    }
    if (conclusion === "NEUTRAL" || conclusion === "SKIPPED") {
      return { kind: "skipped", name, reportedState: conclusion, title, link };
    }
    return {
      kind: "failed",
      name,
      reportedState: conclusion || "FAILURE",
      title,
      link,
    };
  }
  if (typename === "StatusContext") {
    const name = str(obj.context, "StatusContext.context");
    const state = typeof obj.state === "string" ? obj.state.toUpperCase() : "";
    const title = typeof obj.description === "string" ? obj.description : null;
    const link = typeof obj.targetUrl === "string" ? obj.targetUrl : "";
    if (state === "PENDING" || state === "EXPECTED") {
      return { kind: "pending", name, reportedState: state, title, link };
    }
    if (state === "SUCCESS") {
      return { kind: "passed", name, reportedState: "SUCCESS", title, link };
    }
    return {
      kind: "failed",
      name,
      reportedState: state || "FAILURE",
      title,
      link,
    };
  }
  return null;
}

export function parseCheckRollupPage(
  value: unknown,
  allowNullRollup = true,
): CheckRollupPage {
  checkGraphQlErrors(value);
  const commit = record(
    at(value, ["data", "repository", "object"]),
    "repository.object",
  );
  if (commit.statusCheckRollup === null) {
    if (!allowNullRollup) missing("repository.object.statusCheckRollup", null);
    return { headRollupState: null, checks: [], endCursor: null };
  }
  const rollup = record(
    commit.statusCheckRollup,
    "repository.object.statusCheckRollup",
  );
  const headRollupState = nullableEnum(
    rollup.state,
    ROLLUP_STATES,
    "statusCheckRollup.state",
  );
  const contexts = record(rollup.contexts, "statusCheckRollup.contexts");
  const checks = list(contexts.nodes, "contexts.nodes")
    .map(mapRollupNode)
    .filter((c): c is T.Check => c !== null);
  return {
    headRollupState,
    checks,
    endCursor: parseEndCursor(contexts.pageInfo, "contexts.pageInfo"),
  };
}

export function normalizeChecksSnapshot(args: {
  readonly checks: readonly T.Check[];
  readonly mergeStateStatus: GitHubMergeStateStatus | null;
  readonly headRollupState: GitHubRollupState;
}): T.ChecksSnapshot {
  let rollupState: T.RollupState | null = null;
  if (
    args.mergeStateStatus === "BLOCKED" &&
    (args.headRollupState === "ERROR" || args.headRollupState === "FAILURE")
  ) {
    rollupState = "rejected";
  } else if (
    args.headRollupState === "ERROR" ||
    args.headRollupState === "FAILURE"
  ) {
    rollupState = "failed";
  } else if (
    args.headRollupState === "PENDING" ||
    args.headRollupState === "EXPECTED"
  ) {
    rollupState = "pending";
  } else if (args.headRollupState === "SUCCESS") {
    rollupState = "clean";
  }
  return { checks: args.checks, rollupState };
}

function graphqlArgs(
  context: T.PrContext,
  query: string,
  extra: readonly string[],
): [string, ...string[]] {
  const argv: [string, ...string[]] = [
    "gh",
    "api",
    "graphql",
    "--hostname",
    context.host,
  ];
  argv.push(
    "-f",
    `query=${query}`,
    "-f",
    `owner=${context.owner}`,
    "-f",
    `repo=${context.repo}`,
    ...extra,
  );
  return argv;
}

const resolveTimeoutMs = (options?: T.ReadOptions): number | undefined =>
  options?.getTimeoutMs !== undefined
    ? options.getTimeoutMs()
    : options?.timeoutMs;

async function paginate<P extends { readonly endCursor: string | null }>(
  fetchPage: (after: string | null) => Promise<P>,
  cursorPath: string,
): Promise<readonly P[]> {
  const pages: P[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  do {
    const page = await fetchPage(after);
    pages.push(page);
    if (page.endCursor !== null) {
      if (seen.has(page.endCursor)) missing(cursorPath, page.endCursor);
      seen.add(page.endCursor);
    }
    after = page.endCursor;
  } while (after !== null);
  return pages;
}

const prCacheKey = (c: T.PrContext): string =>
  `${c.host}/${c.owner}/${c.repo}#${c.number}`;

export interface GhPrProviderDeps {
  readonly runJson?: (
    argv: readonly [string, ...string[]],
    timeoutMs?: number,
  ) => Promise<unknown>;
}

export class GhPrProvider implements T.PrProvider {
  private readonly runJsonFn: (
    argv: readonly [string, ...string[]],
    timeoutMs?: number,
  ) => Promise<unknown>;
  private readonly viewerCache = new Map<string, string | null>();
  private readonly mergeStateByPr = new Map<string, GitHubMergeStateStatus>();

  constructor(deps: GhPrProviderDeps = {}) {
    this.runJsonFn = deps.runJson ?? runJson;
  }

  async pullRequest(
    target: T.PrTarget,
    options?: T.ReadOptions,
  ): Promise<T.PullRequestFacts> {
    const argv: [string, ...string[]] = ["gh", "pr", "view"];
    if (target.kind === "context") {
      argv.push(String(target.context.number), "-R", repoSlug(target.context));
    } else {
      if (target.pr !== null) argv.push(String(target.pr));
      if (target.repo !== null) argv.push("-R", target.repo);
    }
    argv.push("--json", PR_VIEW_FIELDS);
    const parsed = parsePullRequestWithRawState(
      await this.runJsonFn(argv, resolveTimeoutMs(options)),
    );
    this.mergeStateByPr.set(
      prCacheKey(parsed.facts.context),
      parsed.mergeStateStatus,
    );
    return parsed.facts;
  }

  async reviewThreads(
    context: T.PrContext,
    prAuthorLogin: string | null,
    options?: T.ReadOptions,
  ): Promise<T.ReviewThreadsSnapshot> {
    const pages = await paginate(async (after) => {
      const extra = ["-F", `pr=${context.number}`];
      if (after !== null) extra.push("-f", `after=${after}`);
      const timeoutMs = resolveTimeoutMs(options);
      return parseReviewThreadPage(
        await this.runJsonFn(
          graphqlArgs(context, REVIEW_THREADS_QUERY, extra),
          timeoutMs,
        ),
      );
    }, "reviewThreads.pageInfo.endCursor");
    const last = pages[pages.length - 1];
    const rawThreads = pages.flatMap((p) => p.threads);
    return {
      threads: buildReviewThreads(rawThreads, prAuthorLogin),
      reviewCount: last.reviewCount,
      issueCommentCount: last.issueCommentCount,
    };
  }

  async checks(
    context: T.PrContext,
    headRefOid: string,
    options?: T.ReadOptions,
  ): Promise<T.ChecksSnapshot> {
    const pages = await paginate(async (after) => {
      const extra = ["-f", `oid=${headRefOid}`];
      if (after !== null) extra.push("-f", `after=${after}`);
      const timeoutMs = resolveTimeoutMs(options);
      return parseCheckRollupPage(
        await this.runJsonFn(
          graphqlArgs(context, CHECK_ROLLUP_QUERY, extra),
          timeoutMs,
        ),
        after === null,
      );
    }, "contexts.pageInfo.endCursor");
    const headRollupState = pages[pages.length - 1].headRollupState;
    const checks = pages.flatMap((p) => p.checks);
    const mergeStateStatus =
      this.mergeStateByPr.get(prCacheKey(context)) ?? null;
    return normalizeChecksSnapshot({
      checks,
      mergeStateStatus,
      headRollupState,
    });
  }

  async viewerLogin(
    host: string,
    options?: T.ReadOptions,
  ): Promise<string | null> {
    if (this.viewerCache.has(host)) return this.viewerCache.get(host) ?? null;
    const argv: [string, ...string[]] = [
      "gh",
      "api",
      "user",
      "--hostname",
      host,
    ];
    try {
      const login = parseViewerLogin(
        await this.runJsonFn(argv, resolveTimeoutMs(options)),
      );
      this.viewerCache.set(host, login);
      return login;
    } catch (error) {
      if (error instanceof WatcherQueryError && !error.failure.retryable) {
        this.viewerCache.set(host, null);
        return null;
      }
      throw error;
    }
  }
}
