import os from "node:os";
import path from "node:path";
import { parseArgs as nodeParseArgs } from "node:util";
import {
  buildFilterNotice,
  buildNotices,
  composeFactCheckerPrompt,
  composeFinderPrompt,
  writePromptFiles,
} from "./compose.mts";
import { resolveRepoRoot } from "./git.mts";
import { buildReviewContext } from "./review-md.mts";
import {
  CliUsageError,
  EFFORT_ALIASES,
  EFFORT_CONFIGS,
  PrepareError,
  resolveCaps,
  type EffortLevel,
  type PrepareResult,
} from "./types.mts";

export const USAGE_TEXT = `Usage: prepare-review.mts [options]

Prepare read-only review context and composed prompt files for independent review agents.
Emits a single JSON object (PrepareResult) on stdout when exit code is 0.

Options:
  --effort <level>         Exploration depth: quick | standard | deep (default: standard)
                           Compat aliases: low (=quick), medium/high (=standard), xhigh/max (=deep)
  --fact-check             Force 2-hop independent 3-value fact-check (cannot combine with --rereview)
  --no-fact-check          Force 1-hop execution (overrides deep default)
  --base <ref>             Explicit comparison/trust base ref (fails closed if unresolved)
  --target <spec>          Git revision range (e.g. HEAD~2..HEAD) or repo file/dir path
                           (PR numbers/URLs are rejected; check out safely first)
  --rereview               Convergence re-review mode for verifying fixes or rebuttals to prior findings
                           (always 1 hop; incompatible with --fact-check)
                           Pass prior [Important #k] items (and any rebuttal memo as data) in the subagent message
  --max-findings <n|all>   Override final total finding cap (positive integer or "all")
                           On "all", removes total/final caps (standard/deep keep per-angle 6/8)
                           For 1-hop standard/deep with finite n, per-angle guideline is capped to <= n
                           For 2-hop (--fact-check) with finite n, Hop 1 keeps at least default budget as buffer; final cut runs in Hop 2
                           For 1-hop quick (single-pass), follows n or "all" directly
  --include-nits           Include plain Nit findings suppressed by Default-Quiet
  --include-pre-existing   Include plain Pre-existing findings suppressed by Default-Quiet
  --focus <text>           User-supplied focus memo injected into the prompt
  --out-dir <dir>          Output directory override for generated prompts (default: system tmpdir)
  -h, --help               Show this help message

Orthogonality (--effort vs --include-*):
  --effort controls exploration depth only; Default-Quiet stays ON across all efforts
  unless you opt in with --include-nits / --include-pre-existing.
  Example (thorough audit including nits and typos):
    prepare-review.mts --effort deep --include-nits --include-pre-existing --focus "タイポ検査を重点的に"
  Example (standard review with independent fact-check):
    prepare-review.mts --effort standard --fact-check
  Example (re-review after fix commits):
    prepare-review.mts --rereview --base origin/main --target <prev-sha>..HEAD
  Example (re-review rebuttal-only with 0 fix commits):
    prepare-review.mts --rereview --base origin/main --target HEAD..HEAD

Exit codes:
  0   Success (--help, status: "no-changes", or status: "ready")
  1   Runtime/precondition error (invalid --base, PR target, unresolved diff base, git/IO error)
  64  CLI usage error (unknown flag, invalid value, incompatible flag combination)
`;

export interface CliOptions {
  readonly effort: EffortLevel;
  readonly factCheck: boolean | null;
  readonly base: string | null;
  readonly target: string | null;
  readonly rereview: boolean;
  readonly maxFindings: number | "all" | null;
  readonly includeNits: boolean;
  readonly includePreExisting: boolean;
  readonly focus: string | null;
  readonly outDir: string | null;
}

export type ParseResult =
  | { readonly kind: "help" }
  | { readonly kind: "run"; readonly options: CliOptions };

function parseEffort(value: string): EffortLevel {
  const normalized = value.trim().toLowerCase();
  if (!Object.hasOwn(EFFORT_ALIASES, normalized)) {
    throw new CliUsageError(
      `--effort "${value}" は無効です（quick | standard | deep、互換: low | medium | high | xhigh | max）。`,
    );
  }
  return EFFORT_ALIASES[normalized]!;
}

function parseMaxFindings(value: string): number | "all" {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === "all") return "all";
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new CliUsageError(
      `--max-findings "${value}" は正の整数または "all" を指定してください。`,
    );
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new CliUsageError(
      `--max-findings "${value}" は安全な正の整数である必要があります。`,
    );
  }
  return num;
}

function parseNonEmptyOption(value: string, flag: string): string {
  if (value.trim().length === 0) {
    throw new CliUsageError(`${flag} に空文字は指定できません。`);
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
        effort: { type: "string" },
        "fact-check": { type: "boolean", default: false },
        "no-fact-check": { type: "boolean", default: false },
        base: { type: "string" },
        target: { type: "string" },
        rereview: { type: "boolean", default: false },
        "max-findings": { type: "string" },
        "include-nits": { type: "boolean", default: false },
        "include-pre-existing": { type: "boolean", default: false },
        focus: { type: "string" },
        "out-dir": { type: "string" },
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

  if (v["fact-check"] === true && v["no-fact-check"] === true) {
    throw new CliUsageError(
      "--fact-check と --no-fact-check は同時に指定できません。",
    );
  }

  const rereview = v.rereview === true;
  if (rereview && v["fact-check"] === true) {
    throw new CliUsageError(
      "--rereview と --fact-check は同時に指定できません（--rereview は 1 ホップ固定です）。",
    );
  }

  const effort =
    typeof v.effort === "string" ? parseEffort(v.effort) : "standard";
  const factCheck =
    v["fact-check"] === true
      ? true
      : v["no-fact-check"] === true
        ? false
        : null;
  const base =
    typeof v.base === "string" ? parseNonEmptyOption(v.base, "--base") : null;
  if (base !== null && base.trim().startsWith("-")) {
    throw new CliUsageError(`--base "${base.trim()}" は無効な参照です。`);
  }
  const target =
    typeof v.target === "string"
      ? parseNonEmptyOption(v.target, "--target")
      : null;
  if (target !== null && target.trim().startsWith("-")) {
    throw new CliUsageError(`--target "${target.trim()}" は無効な指定です。`);
  }
  const maxFindings =
    typeof v["max-findings"] === "string"
      ? parseMaxFindings(v["max-findings"])
      : null;
  const focus =
    typeof v.focus === "string"
      ? parseNonEmptyOption(v.focus, "--focus")
      : null;
  const outDir =
    typeof v["out-dir"] === "string"
      ? parseNonEmptyOption(v["out-dir"], "--out-dir")
      : null;

  return {
    kind: "run",
    options: {
      effort,
      factCheck,
      base,
      target,
      rereview,
      maxFindings,
      includeNits: v["include-nits"] === true,
      includePreExisting: v["include-pre-existing"] === true,
      focus,
      outDir,
    },
  };
}

export interface CliRuntime {
  readonly cwd: string;
  readonly sectionsDir?: string;
  readonly stdout: (value: string) => void;
  readonly stderr: (value: string) => void;
}

export const realRuntime = (): CliRuntime => ({
  cwd: process.cwd(),
  stdout: (value) => {
    process.stdout.write(value);
  },
  stderr: (value) => {
    process.stderr.write(value);
  },
});

export function runPrepare(
  options: CliOptions,
  cwd: string,
  sectionsDir?: string,
): PrepareResult {
  const repoRoot = resolveRepoRoot(cwd);
  const ctx = buildReviewContext({
    repoRoot,
    cwd,
    explicitBase: options.base,
    targetSpec: options.target,
    rereview: options.rereview,
  });

  if (ctx.diffEmpty && !options.rereview && ctx.targetKind !== "path") {
    return {
      status: "no-changes",
      notices: buildNotices(ctx, "no-changes"),
      untrackedFiles: ctx.untrackedFiles,
    };
  }

  const useFactCheck = options.rereview
    ? false
    : (options.factCheck ?? EFFORT_CONFIGS[options.effort].defaultFactCheck);
  const hops: 1 | 2 = useFactCheck ? 2 : 1;
  const caps = resolveCaps(options.effort, hops, options.maxFindings);

  const finderContent = composeFinderPrompt({
    ctx,
    effort: options.effort,
    hops,
    rereview: options.rereview,
    caps,
    includeNits: options.includeNits,
    includePreExisting: options.includePreExisting,
    focus: options.focus,
    sectionsDir,
  });

  const factCheckerContent =
    hops === 2
      ? composeFactCheckerPrompt({
          ctx,
          effort: options.effort,
          finalCap: caps.finalOutputCap,
          includeNits: options.includeNits,
          includePreExisting: options.includePreExisting,
          focus: options.focus,
          sectionsDir,
        })
      : null;

  const targetOutDir =
    options.outDir !== null ? path.resolve(cwd, options.outDir) : os.tmpdir();
  const written = writePromptFiles(
    targetOutDir,
    finderContent,
    factCheckerContent,
  );

  const execution =
    hops === 2
      ? {
          hops: 2 as const,
          finderPromptPath: written.finderPromptPath,
          factCheckerPromptPath: written.factCheckerPromptPath!,
        }
      : {
          hops: 1 as const,
          finderPromptPath: written.finderPromptPath,
        };

  return {
    status: "ready",
    execution,
    notices: buildNotices(ctx, "ready"),
    cleanupPaths: written.cleanupPaths,
    meta: {
      repoRoot: ctx.repoRoot,
      effort: options.effort,
      rereview: options.rereview,
      targetKind: ctx.targetKind,
      diffBaseRef: ctx.diffBaseRef,
      trustedBaseSha: ctx.trustedBaseSha,
      trustSource: ctx.trustSource,
      reviewMdStatus: ctx.reviewMdStatus,
      skippedReviewFiles: ctx.skippedReviewFiles,
      untrackedFiles: ctx.untrackedFiles,
      filterNotice: buildFilterNotice(
        options.includeNits,
        options.includePreExisting,
      ),
    },
  };
}

export function main(
  argv: readonly string[],
  runtime: CliRuntime = realRuntime(),
): number {
  let parsed: ParseResult;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    if (!(error instanceof CliUsageError)) throw error;
    runtime.stderr(`error: ${error.message}\nRun with --help for usage.\n`);
    return 64;
  }

  if (parsed.kind === "help") {
    runtime.stdout(USAGE_TEXT);
    return 0;
  }

  try {
    const result = runPrepare(parsed.options, runtime.cwd, runtime.sectionsDir);
    runtime.stdout(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof PrepareError || error instanceof CliUsageError) {
      runtime.stderr(`error: ${error.message}\nRun with --help for usage.\n`);
      return error instanceof CliUsageError ? 64 : 1;
    }
    const msg = error instanceof Error ? error.message : String(error);
    runtime.stderr(`error: ${msg}\nRun with --help for usage.\n`);
    return 1;
  }
}
