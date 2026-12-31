import { isDeepStrictEqual } from "node:util";
import type * as T from "./types.mts";
import {
  DEFAULT_QUERY_TIMEOUT_MS,
  WatcherQueryError,
  nonEmpty,
} from "./types.mts";

export interface WatchClock {
  nowMs(): number;
  observedAt(): string;
  sleepMs(ms: number): Promise<void>;
}

export function buildEligibilityTrack(
  facts: T.PullRequestFacts,
  viewerLogin: string | null,
  allowDraft: boolean,
): T.EligibilityTrack {
  const draft: T.DraftEligibility = !facts.isDraft
    ? "ready"
    : allowDraft
      ? "draft-allowed"
      : "draft";
  if (
    facts.authorLogin !== null &&
    viewerLogin !== null &&
    facts.authorLogin.toLowerCase() === viewerLogin.toLowerCase()
  ) {
    return { ownership: "self", viewerLogin, draft };
  }
  return {
    ownership:
      facts.authorLogin === null || viewerLogin === null ? "unknown" : "other",
    viewerLogin,
    draft,
  };
}

export function buildGitTrack(facts: T.PullRequestFacts): T.GitTrack {
  return { status: facts.mergeability };
}

export function buildChecksTrack(snapshot: T.ChecksSnapshot): T.ChecksTrack {
  const all = snapshot.checks;
  const failed = all.filter((c): c is T.FailedCheck => c.kind === "failed");
  const pending = all.filter((c): c is T.PendingCheck => c.kind === "pending");
  const skipped = all.filter((c): c is T.SkippedCheck => c.kind === "skipped");

  if (failed.length > 0) {
    return { status: "failing", all, failed, pending, skipped };
  }
  if (snapshot.rollupState === "rejected") {
    return { status: "rejected", all, failed, pending, skipped };
  }
  if (snapshot.rollupState === "failed") {
    return { status: "failing", all, failed, pending, skipped };
  }
  if (pending.length > 0 || snapshot.rollupState === "pending") {
    return { status: "pending", all, failed: [], pending, skipped };
  }
  return { status: "clean", all, failed: [], pending: [], skipped };
}

export function buildCommentsTrack(
  threads: readonly T.ReviewThread[],
): T.CommentsTrack {
  const actionable = nonEmpty(threads.filter((t) => !t.awaitingResolution));
  const awaiting = threads.filter((t) => t.awaitingResolution);
  if (actionable !== null) {
    return { status: "actionable", actionable, awaitingResolution: awaiting };
  }
  const awaitingNonEmpty = nonEmpty(awaiting);
  if (awaitingNonEmpty !== null) {
    return {
      status: "awaiting-resolution",
      actionable: [],
      awaitingResolution: awaitingNonEmpty,
    };
  }
  return { status: "clear", actionable: [], awaitingResolution: [] };
}

export function buildApprovalsTrack(
  facts: T.PullRequestFacts,
): T.ApprovalsTrack {
  return { status: facts.approvalState };
}

function readOptionsProvider(args: {
  readonly clock?: WatchClock;
  readonly deadlineMs?: number | null;
  readonly timeoutMs?: number;
}): () => T.ReadOptions | undefined {
  if (
    args.clock !== undefined &&
    args.deadlineMs !== undefined &&
    args.deadlineMs !== null
  ) {
    const { clock, deadlineMs } = args;
    return () => {
      const rem = deadlineMs - clock.nowMs();
      if (rem <= 0) {
        throw new WatcherQueryError({
          kind: "command-timeout",
          retryable: true,
          detail: "shared deadline exceeded before provider query",
        });
      }
      return {
        timeoutMs: Math.max(1, Math.min(DEFAULT_QUERY_TIMEOUT_MS, rem)),
      };
    };
  }
  const staticOpts =
    args.timeoutMs === undefined ? undefined : { timeoutMs: args.timeoutMs };
  return () => staticOpts;
}

export async function readViewerLogin(
  provider: T.PrProvider,
  host: string,
  options?: T.ReadOptions,
): Promise<string | null> {
  try {
    return await provider.viewerLogin(host, options);
  } catch (error) {
    if (error instanceof WatcherQueryError && !error.failure.retryable)
      return null;
    throw error;
  }
}

export async function readSnapshot(args: {
  readonly provider: T.PrProvider;
  readonly target: T.PrTarget;
  readonly timeoutMs?: number;
  readonly clock?: WatchClock;
  readonly deadlineMs?: number | null;
  readonly onContext?: (context: T.PrContext) => void;
  readonly resolveViewerLogin?: (
    host: string,
    options?: T.ReadOptions,
  ) => Promise<string | null>;
}): Promise<T.PrSnapshot> {
  const getOptions = readOptionsProvider(args);
  const facts = await args.provider.pullRequest(args.target, getOptions());
  args.onContext?.(facts.context);

  if (facts.lifecycle === "merged" || facts.mergedAt !== null) {
    return { kind: "merged", context: facts.context, facts };
  }
  if (facts.lifecycle === "closed") {
    return { kind: "closed", context: facts.context, facts };
  }
  if (facts.headRefOid === null) {
    throw new WatcherQueryError({
      kind: "missing-key",
      retryable: true,
      detail: "open pull request missing headRefOid",
    });
  }

  const nextCallOptions = (): T.ReadOptions | undefined => {
    const current = getOptions();
    if (current === undefined) return undefined;
    return args.clock !== undefined &&
      args.deadlineMs !== undefined &&
      args.deadlineMs !== null
      ? {
          timeoutMs: current.timeoutMs,
          getTimeoutMs: () => getOptions()?.timeoutMs,
        }
      : current;
  };

  const resolveViewer = args.resolveViewerLogin
    ? (host: string, opts?: T.ReadOptions) =>
        args.resolveViewerLogin!(host, opts)
    : (host: string, opts?: T.ReadOptions) =>
        readViewerLogin(args.provider, host, opts);

  const [threadsRes, checksRes, viewerRes] = await Promise.allSettled([
    (async () =>
      args.provider.reviewThreads(
        facts.context,
        facts.authorLogin,
        nextCallOptions(),
      ))(),
    (async () =>
      args.provider.checks(
        facts.context,
        facts.headRefOid!,
        nextCallOptions(),
      ))(),
    (async () => resolveViewer(facts.context.host, nextCallOptions()))(),
  ]);

  const rejected = [threadsRes, checksRes, viewerRes]
    .filter((r): r is PromiseRejectedResult => r.status === "rejected")
    .map((r) => r.reason);
  if (rejected.length > 0) {
    const unexpected = rejected.find((e) => !(e instanceof WatcherQueryError));
    if (unexpected !== undefined) throw unexpected;
    const permanent = rejected.find(
      (e) => e instanceof WatcherQueryError && !e.failure.retryable,
    );
    throw permanent ?? rejected[0];
  }

  const threadData = (
    threadsRes as PromiseFulfilledResult<T.ReviewThreadsSnapshot>
  ).value;
  const checksData = (checksRes as PromiseFulfilledResult<T.ChecksSnapshot>)
    .value;
  const viewerLogin = (viewerRes as PromiseFulfilledResult<string | null>)
    .value;

  return {
    kind: "open",
    context: facts.context,
    facts,
    viewerLogin,
    threads: threadData.threads,
    reviewCount: threadData.reviewCount,
    issueCommentCount: threadData.issueCommentCount,
    checks: checksData,
  };
}

function closedPrMetadata(facts: T.PullRequestFacts): T.ClosedPrMetadata {
  return {
    context: facts.context,
    url: facts.url,
    headRefOid: facts.headRefOid,
    headRefName: facts.headRefName,
    baseRefName: facts.baseRefName,
    authorLogin: facts.authorLogin,
    mergedAt: facts.mergedAt,
  };
}

function openPrMetadata(
  snapshot: Extract<T.PrSnapshot, { readonly kind: "open" }>,
): T.OpenPrMetadata {
  if (snapshot.facts.headRefOid === null) {
    throw new WatcherQueryError({
      kind: "missing-key",
      retryable: true,
      detail: "open pull request missing headRefOid",
    });
  }
  return {
    context: snapshot.context,
    headRepo: snapshot.facts.headRepo,
    url: snapshot.facts.url,
    headRefOid: snapshot.facts.headRefOid,
    headRefName: snapshot.facts.headRefName,
    baseRefName: snapshot.facts.baseRefName,
    authorLogin: snapshot.facts.authorLogin,
    reviewCount: snapshot.reviewCount,
    issueCommentCount: snapshot.issueCommentCount,
  };
}

export function evaluatePr(
  snapshot: T.PrSnapshot,
  allowDraft = false,
): T.PrEvaluation {
  // 1. Lifecycle short-circuit
  if (snapshot.kind === "merged") {
    return {
      outcome: "MERGED",
      pr: closedPrMetadata(snapshot.facts),
      reasons: [],
    };
  }
  if (snapshot.kind === "closed") {
    return {
      outcome: "CLOSED",
      pr: closedPrMetadata(snapshot.facts),
      reasons: ["lifecycle:closed"],
    };
  }

  const pr = openPrMetadata(snapshot);
  const eligibility = buildEligibilityTrack(
    snapshot.facts,
    snapshot.viewerLogin,
    allowDraft,
  );
  const git = buildGitTrack(snapshot.facts);
  const checks = buildChecksTrack(snapshot.checks);
  const comments = buildCommentsTrack(snapshot.threads);
  const approvals = buildApprovalsTrack(snapshot.facts);
  const tracks: T.PrTracks = { eligibility, git, checks, comments, approvals };

  // 2. Eligibility gate
  const eligibilityReasons: T.HumanReason[] = [];
  if (eligibility.ownership !== "self")
    eligibilityReasons.push("eligibility:not-pr-author");
  if (eligibility.draft === "draft")
    eligibilityReasons.push("eligibility:draft");
  const nonEmptyEligibility = nonEmpty(eligibilityReasons);
  if (nonEmptyEligibility !== null) {
    return { outcome: "NEEDS_HUMAN", pr, tracks, reasons: nonEmptyEligibility };
  }

  // 3. Git computing wait
  if (git.status === "computing") {
    const waitingReasons: T.NonEmpty<T.WaitingReason> =
      checks.status === "pending"
        ? ["git:computing", "checks:pending"]
        : ["git:computing"];
    return { outcome: "WAITING", pr, tracks, reasons: waitingReasons };
  }

  // 4. Actionable blockers (fail-fast even if other checks are pending)
  const actionReasons: T.ActionReason[] = [];
  if (git.status === "conflicts") actionReasons.push("git:conflicts");
  if (git.status === "behind") actionReasons.push("git:behind");
  if (comments.status === "actionable")
    actionReasons.push("comments:actionable");
  if (checks.status === "failing") actionReasons.push("checks:failing");
  if (checks.status === "rejected") actionReasons.push("checks:rejected");
  const nonEmptyAction = nonEmpty(actionReasons);
  if (nonEmptyAction !== null) {
    return { outcome: "ACTION_REQUIRED", pr, tracks, reasons: nonEmptyAction };
  }

  // 5. Pending checks wait
  if (checks.status === "pending") {
    return { outcome: "WAITING", pr, tracks, reasons: ["checks:pending"] };
  }

  // 6. Post-check human gates
  const humanReasons: T.HumanReason[] = [];
  if (comments.status === "awaiting-resolution") {
    const hasBotAwaiting = comments.awaitingResolution.some((t) => t.isBot);
    const hasHumanAwaiting = comments.awaitingResolution.some((t) => !t.isBot);
    if (hasBotAwaiting && checks.skipped.length > 0) {
      if (hasHumanAwaiting) humanReasons.push("comments:awaiting-resolution");
      humanReasons.push("comments:unverified-bot-threads");
    } else {
      humanReasons.push("comments:awaiting-resolution");
    }
  }
  if (approvals.status === "review-required")
    humanReasons.push("approvals:review-required");
  if (approvals.status === "changes-requested")
    humanReasons.push("approvals:changes-requested");
  if (git.status === "blocked") humanReasons.push("git:blocked");
  const nonEmptyHuman = nonEmpty(humanReasons);
  if (nonEmptyHuman !== null) {
    return { outcome: "NEEDS_HUMAN", pr, tracks, reasons: nonEmptyHuman };
  }

  // 7. Ready with compile-time ReadyTracks proof
  if (
    eligibility.ownership !== "self" ||
    eligibility.draft === "draft" ||
    git.status !== "clean" ||
    checks.status !== "clean" ||
    comments.status !== "clear" ||
    (approvals.status !== "approved" && approvals.status !== "none")
  ) {
    throw new Error("unreachable: non-ready track reached READY evaluation");
  }
  const readyTracks: T.ReadyTracks = {
    eligibility: {
      ownership: eligibility.ownership,
      viewerLogin: eligibility.viewerLogin,
      draft: eligibility.draft,
    },
    git: { status: git.status },
    checks,
    comments,
    approvals: { status: approvals.status },
  };
  return { outcome: "READY", pr, tracks: readyTracks, reasons: [] };
}

export const queryBackoffSeconds = (
  interval: number,
  failures: number,
): number => Math.min(Math.max(interval, 60) * 2 ** (failures - 1), 300);

interface Envelope<M extends T.WatchMode> {
  readonly schemaVersion: 2;
  readonly sequence: number;
  readonly observedAt: string;
  readonly mode: M;
}
type Payload<V> = V extends unknown
  ? Omit<V, keyof Envelope<T.WatchMode>>
  : never;

export function verdictFactory<M extends T.WatchMode>(
  clock: WatchClock,
  mode: M,
) {
  let sequence = 0;
  return function stamp<const P extends Payload<T.WatcherVerdict>>(
    payload: P,
  ): Envelope<M> & P {
    return {
      schemaVersion: 2,
      sequence: (sequence += 1),
      observedAt: clock.observedAt(),
      mode,
      ...payload,
    };
  };
}

type NonWaitingEvaluation = Exclude<
  T.PrEvaluation,
  { readonly outcome: "WAITING" }
>;

type NonWaitingPayload =
  | {
      readonly kind: "READY";
      readonly terminal: true;
      readonly exitCode: 0;
      readonly pr: T.OpenPrMetadata;
      readonly tracks: T.ReadyTracks;
      readonly reasons: readonly [];
    }
  | {
      readonly kind: "MERGED";
      readonly terminal: true;
      readonly exitCode: 0;
      readonly pr: T.ClosedPrMetadata;
      readonly reasons: readonly [];
    }
  | {
      readonly kind: "CLOSED";
      readonly terminal: true;
      readonly exitCode: 4;
      readonly pr: T.ClosedPrMetadata;
      readonly reasons: readonly ["lifecycle:closed"];
    }
  | {
      readonly kind: "ACTION_REQUIRED";
      readonly terminal: true;
      readonly exitCode: 2;
      readonly pr: T.OpenPrMetadata;
      readonly tracks: T.PrTracks;
      readonly reasons: T.NonEmpty<T.ActionReason>;
    }
  | {
      readonly kind: "NEEDS_HUMAN";
      readonly terminal: true;
      readonly exitCode: 3;
      readonly pr: T.OpenPrMetadata;
      readonly tracks: T.PrTracks;
      readonly reasons: T.NonEmpty<T.HumanReason>;
    };

function toTerminalPayload(
  evaluation: NonWaitingEvaluation,
): NonWaitingPayload {
  switch (evaluation.outcome) {
    case "READY":
      return {
        kind: "READY",
        terminal: true,
        exitCode: 0,
        pr: evaluation.pr,
        tracks: evaluation.tracks,
        reasons: evaluation.reasons,
      };
    case "MERGED":
      return {
        kind: "MERGED",
        terminal: true,
        exitCode: 0,
        pr: evaluation.pr,
        reasons: evaluation.reasons,
      };
    case "CLOSED":
      return {
        kind: "CLOSED",
        terminal: true,
        exitCode: 4,
        pr: evaluation.pr,
        reasons: evaluation.reasons,
      };
    case "ACTION_REQUIRED":
      return {
        kind: "ACTION_REQUIRED",
        terminal: true,
        exitCode: 2,
        pr: evaluation.pr,
        tracks: evaluation.tracks,
        reasons: evaluation.reasons,
      };
    case "NEEDS_HUMAN":
      return {
        kind: "NEEDS_HUMAN",
        terminal: true,
        exitCode: 3,
        pr: evaluation.pr,
        tracks: evaluation.tracks,
        reasons: evaluation.reasons,
      };
  }
}

export async function runOnce(args: {
  readonly provider: T.PrProvider;
  readonly clock: WatchClock;
  readonly target: T.PrTarget;
  readonly allowDraft: boolean;
  readonly timeout?: number;
}): Promise<T.TerminalVerdict> {
  const stamp = verdictFactory(args.clock, "once");
  const deadlineMs =
    args.timeout !== undefined && args.timeout > 0
      ? args.clock.nowMs() + args.timeout * 1_000
      : null;
  try {
    const snapshot = await readSnapshot({
      provider: args.provider,
      target: args.target,
      clock: args.clock,
      deadlineMs,
    });
    const evaluation = evaluatePr(snapshot, args.allowDraft);
    if (evaluation.outcome === "WAITING") {
      return stamp({
        kind: "WAITING",
        terminal: true,
        exitCode: 6,
        pr: evaluation.pr,
        tracks: evaluation.tracks,
        reasons: evaluation.reasons,
      });
    }
    return stamp(toTerminalPayload(evaluation));
  } catch (error) {
    if (!(error instanceof WatcherQueryError)) throw error;
    return stamp({
      kind: "ERROR",
      terminal: true,
      exitCode: 7,
      failures: 1,
      failure: error.failure,
    });
  }
}

export async function runWatch(args: {
  readonly provider: T.PrProvider;
  readonly clock: WatchClock;
  readonly emit: (verdict: T.ProgressVerdict) => void;
  readonly target: T.PrTarget;
  readonly options: T.PollingOptions;
}): Promise<T.TerminalVerdict> {
  const stamp = verdictFactory(args.clock, "watch");
  const deadlineMs =
    args.options.timeout > 0
      ? args.clock.nowMs() + args.options.timeout * 1_000
      : null;
  let currentTarget = args.target;
  let lastContext: T.PrContext | undefined;
  let lastWaiting:
    { pr: T.PrContext; reasons: T.NonEmpty<T.WaitingReason> } | undefined;
  let failures = 0;
  const cachedViewerByHost = new Map<string, string | null>();
  const resolveViewerLogin = async (
    host: string,
    opts?: T.ReadOptions,
  ): Promise<string | null> => {
    if (cachedViewerByHost.has(host))
      return cachedViewerByHost.get(host) ?? null;
    const login = await readViewerLogin(args.provider, host, opts);
    cachedViewerByHost.set(host, login);
    return login;
  };

  const remainingMs = (): number | null =>
    deadlineMs === null ? null : Math.max(0, deadlineMs - args.clock.nowMs());
  const deadlineExpired = (): boolean =>
    deadlineMs !== null && args.clock.nowMs() >= deadlineMs;
  const sleepCapped = async (seconds: number): Promise<void> => {
    const rem = remainingMs();
    const waitMs = seconds * 1_000;
    await args.clock.sleepMs(rem === null ? waitMs : Math.min(waitMs, rem));
  };

  while (true) {
    let snapshot: T.PrSnapshot;
    try {
      snapshot = await readSnapshot({
        provider: args.provider,
        target: currentTarget,
        clock: args.clock,
        deadlineMs,
        onContext: (context) => {
          lastContext = context;
          currentTarget = { kind: "context", context };
        },
        resolveViewerLogin,
      });
      failures = 0;
    } catch (error) {
      if (!(error instanceof WatcherQueryError)) throw error;
      failures += 1;
      if (!error.failure.retryable) {
        return stamp({
          kind: "ERROR",
          terminal: true,
          exitCode: 7,
          failures,
          failure: error.failure,
        });
      }
      if (deadlineExpired()) {
        return stamp({
          kind: "TIMEOUT",
          terminal: true,
          exitCode: 5,
          ...(lastContext !== undefined ? { pr: lastContext } : {}),
          reasons: [],
          failure: error.failure,
        });
      }
      if (failures >= args.options.maxQueryErrors) {
        return stamp({
          kind: "ERROR",
          terminal: true,
          exitCode: 7,
          failures,
          failure: error.failure,
        });
      }
      const rawRetrySeconds = queryBackoffSeconds(
        args.options.interval,
        failures,
      );
      const rem = remainingMs();
      const retryInSeconds =
        rem === null ? rawRetrySeconds : Math.min(rawRetrySeconds, rem / 1_000);
      lastWaiting = undefined;
      args.emit(
        stamp({
          kind: "RETRY",
          terminal: false,
          failure: error.failure,
          consecutiveFailures: failures,
          retryInSeconds,
        }),
      );
      await sleepCapped(retryInSeconds);
      if (deadlineExpired()) {
        return stamp({
          kind: "TIMEOUT",
          terminal: true,
          exitCode: 5,
          ...(lastContext !== undefined ? { pr: lastContext } : {}),
          reasons: [],
          failure: error.failure,
        });
      }
      continue;
    }

    const evaluation = evaluatePr(snapshot, args.options.allowDraft);
    if (evaluation.outcome !== "WAITING") {
      return stamp(toTerminalPayload(evaluation));
    }
    const waiting = { pr: evaluation.pr.context, reasons: evaluation.reasons };
    if (!isDeepStrictEqual(lastWaiting, waiting)) {
      args.emit(stamp({ kind: "WAITING", terminal: false, ...waiting }));
      lastWaiting = waiting;
    }
    if (deadlineExpired()) {
      return stamp({
        kind: "TIMEOUT",
        terminal: true,
        exitCode: 5,
        pr: evaluation.pr.context,
        reasons: evaluation.reasons,
      });
    }
    await sleepCapped(args.options.interval);
    if (deadlineExpired()) {
      return stamp({
        kind: "TIMEOUT",
        terminal: true,
        exitCode: 5,
        pr: evaluation.pr.context,
        reasons: evaluation.reasons,
      });
    }
  }
}
