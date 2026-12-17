import type * as T from "./types.mts";
import { prUrl } from "./types.mts";

export const renderJson = (verdict: T.WatcherVerdict): string =>
  `${JSON.stringify(verdict)}\n`;

const sanitizeTerminal = (value: string): string => {
  const oneLine = value.replace(/\r?\n/g, " ");
  let out = "";
  for (const ch of oneLine) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      out += `\\x${code.toString(16).padStart(2, "0")}`;
    } else {
      out += ch;
    }
  }
  return out;
};

function checksCell(checks: T.ChecksTrack): string {
  switch (checks.status) {
    case "clean":
      return checks.all.length === 0 ? "none" : "pass";
    case "pending":
      return checks.pending.length > 0
        ? `pending (${checks.pending.length})`
        : "pending";
    case "failing": {
      const pendingPart =
        checks.pending.length > 0 ? `, pending (${checks.pending.length})` : "";
      return `fail (${checks.failed.length})${pendingPart}`;
    }
    case "rejected":
      return "rejected";
    default: {
      const exhaustive: never = checks;
      return exhaustive;
    }
  }
}

function commentsCell(comments: T.CommentsTrack): string {
  if (comments.status === "clear") return "clear";
  const parts: string[] = [];
  if (comments.actionable.length > 0)
    parts.push(`${comments.actionable.length} actionable`);
  if (comments.awaitingResolution.length > 0) {
    parts.push(`${comments.awaitingResolution.length} awaiting`);
  }
  return parts.join(", ");
}

function threadLine(t: T.ReviewThread): string {
  const c = t.firstComment;
  const snippet = sanitizeTerminal(c?.body ?? "")
    .trim()
    .slice(0, 140);
  return [
    sanitizeTerminal(t.id),
    sanitizeTerminal(t.path ?? "None"),
    t.line ?? "None",
    sanitizeTerminal(c?.authorLogin ?? "None"),
    `isBot=${t.isBot}`,
    `outdated=${t.isOutdated}`,
    `awaiting=${t.awaitingResolution}`,
    `comments=${t.commentCount}`,
    snippet,
  ].join(" ");
}

function checkLine(c: T.FailedCheck): string {
  return [
    sanitizeTerminal(c.name),
    sanitizeTerminal(c.reportedState),
    sanitizeTerminal(c.title ?? ""),
    sanitizeTerminal(c.link),
  ]
    .filter(Boolean)
    .join(" ");
}

function formatReasons(reasons: readonly T.PrReason[]): string {
  return reasons.length === 0 ? "none" : reasons.join(", ");
}

function renderTrackSummaryLines(
  pr: T.OpenPrMetadata,
  tracks: T.PrTracks,
  outcome: string,
  reasons: readonly T.PrReason[],
): string[] {
  const lines = [
    "| PR | Git | Checks | Comments | Approvals | Outcome |",
    "| --- | --- | --- | --- | --- | --- |",
    `| [#${pr.context.number}](${sanitizeTerminal(pr.url || prUrl(pr.context))}) | ${tracks.git.status} | ${checksCell(tracks.checks)} | ${commentsCell(tracks.comments)} | ${tracks.approvals.status} | ${outcome} |`,
    `Eligibility: ownership=${tracks.eligibility.ownership} viewer=${sanitizeTerminal(tracks.eligibility.viewerLogin ?? "null")} draft=${tracks.eligibility.draft}`,
    `Outcome: ${outcome}`,
    `Reasons: ${formatReasons(reasons)}`,
    `headRefName=${sanitizeTerminal(pr.headRefName)} baseRefName=${sanitizeTerminal(pr.baseRefName)} headRefOid=${sanitizeTerminal(pr.headRefOid)}`,
    `reviews=${pr.reviewCount} issueComments=${pr.issueCommentCount}`,
  ];
  if (tracks.checks.failed.length > 0) {
    lines.push(...tracks.checks.failed.map(checkLine));
  }
  if (tracks.comments.actionable.length > 0) {
    lines.push(...tracks.comments.actionable.map(threadLine));
  }
  if (tracks.comments.awaitingResolution.length > 0) {
    lines.push(...tracks.comments.awaitingResolution.map(threadLine));
  }
  return lines;
}

export function renderPretty(verdict: T.WatcherVerdict): string {
  switch (verdict.kind) {
    case "WAITING":
      if (!verdict.terminal) {
        return `WAITING: pr=#${verdict.pr.number}; reasons=${formatReasons(verdict.reasons)}\n`;
      }
      return (
        [
          `WAITING: pr=#${verdict.pr.context.number}`,
          ...renderTrackSummaryLines(
            verdict.pr,
            verdict.tracks,
            "WAITING",
            verdict.reasons,
          ),
        ].join("\n") + "\n"
      );
    case "RETRY":
      return `RETRY: failure #${verdict.consecutiveFailures}; retrying in ${verdict.retryInSeconds}s\ndetail=${sanitizeTerminal(verdict.failure.detail)}\n`;
    case "READY":
      return (
        [
          `READY: pr=#${verdict.pr.context.number} headRefOid=${sanitizeTerminal(verdict.pr.headRefOid)}`,
          ...renderTrackSummaryLines(
            verdict.pr,
            verdict.tracks,
            "READY",
            verdict.reasons,
          ),
        ].join("\n") + "\n"
      );
    case "ACTION_REQUIRED":
      return (
        [
          `ACTION_REQUIRED: pr=#${verdict.pr.context.number}`,
          ...renderTrackSummaryLines(
            verdict.pr,
            verdict.tracks,
            "ACTION_REQUIRED",
            verdict.reasons,
          ),
        ].join("\n") + "\n"
      );
    case "NEEDS_HUMAN":
      return (
        [
          `NEEDS_HUMAN: pr=#${verdict.pr.context.number}`,
          ...renderTrackSummaryLines(
            verdict.pr,
            verdict.tracks,
            "NEEDS_HUMAN",
            verdict.reasons,
          ),
        ].join("\n") + "\n"
      );
    case "MERGED":
      return `MERGED: pr=#${verdict.pr.context.number} mergedAt=${sanitizeTerminal(verdict.pr.mergedAt ?? "null")}\nOutcome: MERGED\nReasons: none\n`;
    case "CLOSED":
      return `CLOSED: pr=#${verdict.pr.context.number}\nOutcome: CLOSED\nReasons: ${formatReasons(verdict.reasons)}\n`;
    case "TIMEOUT":
      return verdict.failure !== undefined
        ? `TIMEOUT: PR status remained unavailable (${sanitizeTerminal(verdict.failure.detail)})\n`
        : `TIMEOUT: pr=#${verdict.pr.number}; reasons=${formatReasons(verdict.reasons)}\n`;
    case "ERROR":
      return `ERROR: failures=${verdict.failures} retryable=${verdict.failure.retryable} detail=${sanitizeTerminal(verdict.failure.detail)}\n`;
    default: {
      const exhaustive: never = verdict;
      return exhaustive;
    }
  }
}
