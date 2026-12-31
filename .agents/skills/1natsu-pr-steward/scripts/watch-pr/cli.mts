import { parseArgs as nodeParseArgs } from "node:util";
import { GhPrProvider } from "./adapters/github.mts";
import { runOnce, runWatch, type WatchClock } from "./policy.mts";
import { renderJson, renderPretty } from "./render.mts";
import type * as T from "./types.mts";
import { parsePrNumber } from "./types.mts";

const DEFAULT_INTERVAL_SECONDS = 120;
export const MAX_TIMEOUT_MS = 2_147_483_647;
export const MAX_DURATION_SECONDS = Math.floor(Number.MAX_SAFE_INTEGER / 1_000);

export const USAGE_TEXT = `Usage: watch-pr.mts [--once | --watch] [--pr <number>] [-R|--repo <[HOST/]OWNER/REPO>]
                    [--interval <seconds>] [--timeout <seconds>]
                    [--max-query-errors <count>] [--allow-draft] [--pretty] [-h|--help]

Watch a single PR and emit structured JSON (NDJSON while watching) or --pretty text.

Options:
  --once                         Evaluate once and exit with the verdict exit code
  --watch                        Poll until a terminal verdict (default); omit repeated WAITING events
  --pr <number>                  Pull request number (leading # allowed)
  -R, --repo <[HOST/]OWNER/REPO> Target repository (requires --pr)
  --interval <seconds>           Poll interval in seconds (default: ${DEFAULT_INTERVAL_SECONDS})
  --timeout <seconds>            Deadline in seconds; 0 disables it (default: 0)
  --max-query-errors <count>     Consecutive transient query-error limit (default: 5)
  --allow-draft                  Allow draft PRs without stopping on eligibility:draft in --once and --watch
  --pretty                       Render lossy human-readable summary instead of JSON (human display only; omit for agents)
  -h, --help                     Show this help message
`;

export interface CliOptions {
  readonly mode: T.WatchMode;
  readonly pr: T.PrNumber | null;
  readonly repo: string | null;
  readonly pretty: boolean;
  readonly polling: T.PollingOptions;
}

export type ParseResult =
  | { readonly kind: "help" }
  | { readonly kind: "run"; readonly options: CliOptions };

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

function parseFiniteNumber(
  value: string,
  flag: string,
  min: number,
  exclusive: boolean,
  max = Number.POSITIVE_INFINITY,
): number {
  const parsed = value.trim() === "" ? Number.NaN : Number(value);
  if (
    !Number.isFinite(parsed) ||
    (exclusive ? parsed <= min : parsed < min) ||
    parsed > max
  ) {
    throw new CliUsageError(
      parsed > max
        ? `${flag} must not exceed ${max} seconds`
        : `${flag} must be ${exclusive ? "greater than zero" : "zero or greater"}`,
    );
  }
  return parsed;
}

function parsePositiveInt(value: string, flag: string): number {
  const parsed = /^[1-9]\d*$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CliUsageError(`${flag} must be a positive integer`);
  }
  return parsed;
}

function parsePrOption(value: string): T.PrNumber {
  if (!/^#?[1-9]\d*$/.test(value))
    throw new CliUsageError("--pr must be a positive integer");
  try {
    return parsePrNumber(Number(value.replace(/^#/, "")), "--pr");
  } catch {
    throw new CliUsageError("--pr must be a positive integer");
  }
}

function parseRepoOption(value: string): string {
  const parts = value.split("/");
  if (
    value.trim() !== value ||
    value.length === 0 ||
    value.startsWith("-") ||
    /\s/.test(value) ||
    (parts.length !== 2 && parts.length !== 3) ||
    parts.some((p) => p.length === 0 || p === "." || p === "..")
  ) {
    throw new CliUsageError("--repo must be in [HOST/]OWNER/REPO format");
  }
  return value;
}

export function parseCliArgs(argv: readonly string[]): ParseResult {
  let parsed: ReturnType<typeof nodeParseArgs>;
  try {
    parsed = nodeParseArgs({
      args: [...argv],
      allowPositionals: false,
      strict: true,
      options: {
        once: { type: "boolean", default: false },
        watch: { type: "boolean", default: false },
        pr: { type: "string" },
        repo: { type: "string", short: "R" },
        interval: { type: "string" },
        timeout: { type: "string" },
        "max-query-errors": { type: "string" },
        "allow-draft": { type: "boolean", default: false },
        pretty: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    throw new CliUsageError(
      error instanceof Error ? error.message : String(error),
    );
  }
  const v = parsed.values;
  if (v.help === true) return { kind: "help" };
  if (v.once === true && v.watch === true) {
    throw new CliUsageError("--once and --watch cannot be used together");
  }
  const pr = typeof v.pr === "string" ? parsePrOption(v.pr) : null;
  const repo = typeof v.repo === "string" ? parseRepoOption(v.repo) : null;
  if (repo !== null && pr === null)
    throw new CliUsageError("--repo requires --pr");
  return {
    kind: "run",
    options: {
      mode: v.once === true ? "once" : "watch",
      pr,
      repo,
      pretty: v.pretty === true,
      polling: {
        interval:
          typeof v.interval === "string"
            ? parseFiniteNumber(
                v.interval,
                "--interval",
                0,
                true,
                MAX_DURATION_SECONDS,
              )
            : DEFAULT_INTERVAL_SECONDS,
        timeout:
          typeof v.timeout === "string"
            ? parseFiniteNumber(
                v.timeout,
                "--timeout",
                0,
                false,
                MAX_DURATION_SECONDS,
              )
            : 0,
        maxQueryErrors:
          typeof v["max-query-errors"] === "string"
            ? parsePositiveInt(v["max-query-errors"], "--max-query-errors")
            : 5,
        allowDraft: v["allow-draft"] === true,
      },
    },
  };
}

export async function sleepMs(
  ms: number,
  timer: (callback: () => void, delayMs: number) => unknown = setTimeout,
): Promise<void> {
  let remaining = ms;
  while (remaining > 0) {
    const chunk = Math.min(remaining, MAX_TIMEOUT_MS);
    await new Promise<void>((resolve) => {
      timer(resolve, chunk);
    });
    remaining -= chunk;
  }
}

export interface CliRuntime {
  readonly provider: T.PrProvider;
  readonly clock: WatchClock;
  readonly stdout: (value: string) => void;
  readonly stderr: (value: string) => void;
}

export const realRuntime = (): CliRuntime => ({
  provider: new GhPrProvider(),
  clock: {
    nowMs: () => performance.now(),
    observedAt: () => new Date().toISOString(),
    sleepMs: (ms) => sleepMs(ms),
  },
  stdout: (value) => {
    process.stdout.write(value);
  },
  stderr: (value) => {
    process.stderr.write(value);
  },
});

export async function main(
  argv: readonly string[],
  runtime: CliRuntime = realRuntime(),
): Promise<number> {
  let parsed: ParseResult;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    if (!(error instanceof CliUsageError)) throw error;
    runtime.stderr(`error: ${error.message}\n`);
    return 64;
  }
  if (parsed.kind === "help") {
    runtime.stdout(USAGE_TEXT);
    return 0;
  }
  const { options } = parsed;
  const render = options.pretty ? renderPretty : renderJson;
  const target: T.PrTarget = {
    kind: "query",
    pr: options.pr,
    repo: options.repo,
  };
  const verdict =
    options.mode === "once"
      ? await runOnce({
          provider: runtime.provider,
          clock: runtime.clock,
          target,
          allowDraft: options.polling.allowDraft,
          timeout: options.polling.timeout,
        })
      : await runWatch({
          provider: runtime.provider,
          clock: runtime.clock,
          emit: (progress) => runtime.stdout(render(progress)),
          target,
          options: options.polling,
        });
  runtime.stdout(render(verdict));
  return verdict.exitCode;
}
