/**
 * Streamable HTTP MCP <-> stdio MCP の薄い 1:1 変換ブリッジ（外部依存ゼロ・Bun ランタイム）。
 *
 * `bin/fnox-mcp-bridge` から `fnox proxy run --sandbox` 配下で起動される前提。
 * 認証ヘッダには fnox proxy が env に注入したダミープレースホルダを載せるだけで、
 * 実トークンは fnox proxy 層が許可ドメイン宛の送信時にのみ差し替える。
 *
 * Usage:
 *   bun mcp-stdio-http-bridge.ts <url> <secret_env> [header] [scheme]
 *     例) https://api.githubcopilot.com/mcp/x/repos/readonly GITHUB_MCP_TOKEN
 *         https://api.example.com/mcp SOME_API_KEY X-API-Key ''
 */

export interface BridgeConfig {
	url: string;
	authHeaderName: string;
	authHeaderValue: string;
}

export interface BridgeDeps {
	fetchFn?: (
		input: string | URL | Request,
		init?: RequestInit,
	) => Promise<Response>;
	writeStdout: (line: string) => void;
	writeStderr: (line: string) => void;
}

interface JsonRpcMessage {
	jsonrpc?: string;
	id?: string | number | null;
	method?: string;
	result?: {
		protocolVersion?: unknown;
	};
}

/**
 * WHATWG SSE 仕様に沿ってチャンク単位で `data:` イベントを抽出するパーサ。
 * 複数行 `data:` の結合、`\r\n` / `\n` 混在、チャンク境界またぎに対応する。
 */
export class SseParser {
	private buffer = "";
	private dataLines: string[] = [];

	push(chunk: string): string[] {
		this.buffer += chunk;
		const events: string[] = [];

		while (true) {
			const nlIndex = this.buffer.indexOf("\n");
			if (nlIndex === -1) break;

			let line = this.buffer.slice(0, nlIndex);
			this.buffer = this.buffer.slice(nlIndex + 1);
			if (line.endsWith("\r")) {
				line = line.slice(0, -1);
			}

			this.processLine(line, events);
		}

		return events;
	}

	flush(): string[] {
		const events: string[] = [];
		if (this.buffer.length > 0) {
			let line = this.buffer;
			this.buffer = "";
			if (line.endsWith("\r")) {
				line = line.slice(0, -1);
			}
			this.processLine(line, events);
		}
		this.emitBuffered(events);
		return events;
	}

	private processLine(line: string, events: string[]): void {
		if (line === "") {
			this.emitBuffered(events);
			return;
		}
		if (line.startsWith(":")) {
			return;
		}
		const colon = line.indexOf(":");
		const field = colon === -1 ? line : line.slice(0, colon);
		let value = colon === -1 ? "" : line.slice(colon + 1);
		if (value.startsWith(" ")) {
			value = value.slice(1);
		}
		if (field === "data") {
			this.dataLines.push(value);
		}
	}

	private emitBuffered(events: string[]): void {
		if (this.dataLines.length === 0) return;
		const data = this.dataLines.join("\n");
		this.dataLines = [];
		if (data.trim().length > 0) {
			events.push(data);
		}
	}
}

export function formatJsonRpcError(
	id: string | number,
	code: number,
	message: string,
): string {
	return JSON.stringify({
		jsonrpc: "2.0",
		id,
		error: { code, message },
	});
}

function isRequestId(id: unknown): id is string | number {
	return typeof id === "string" || typeof id === "number";
}

export function createBridge(config: BridgeConfig, deps: BridgeDeps) {
	const fetchFn = deps.fetchFn ?? fetch;
	let sessionId: string | undefined;
	let protocolVersion: string | undefined;

	function emitJsonPayload(raw: string): void {
		const trimmed = raw.trim();
		if (trimmed.length === 0) return;

		try {
			const parsed = JSON.parse(trimmed) as JsonRpcMessage;
			if (
				parsed &&
				typeof parsed === "object" &&
				typeof parsed.result?.protocolVersion === "string"
			) {
				protocolVersion = parsed.result.protocolVersion;
			}
			// stdio JSON-RPC は改行区切りのため、整形済み JSON が返っても必ず 1 行に正規化する。
			deps.writeStdout(JSON.stringify(parsed));
		} catch {
			deps.writeStderr(
				`[mcp-stdio-http-bridge] ignored non-JSON payload: ${trimmed.slice(0, 200)}`,
			);
		}
	}

	async function handleLine(rawLine: string): Promise<void> {
		const trimmed = rawLine.trim();
		if (trimmed.length === 0) return;

		let outgoing: JsonRpcMessage;
		try {
			outgoing = JSON.parse(trimmed) as JsonRpcMessage;
		} catch (err) {
			deps.writeStderr(
				`[mcp-stdio-http-bridge] invalid JSON on stdin: ${err instanceof Error ? err.message : String(err)}`,
			);
			return;
		}

		const requestId = isRequestId(outgoing?.id) ? outgoing.id : undefined;

		const headers: Record<string, string> = {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			[config.authHeaderName]: config.authHeaderValue,
		};
		if (sessionId) {
			headers["Mcp-Session-Id"] = sessionId;
		}
		if (protocolVersion) {
			headers["MCP-Protocol-Version"] = protocolVersion;
		}

		let res: Response;
		try {
			res = await fetchFn(config.url, {
				method: "POST",
				headers,
				body: trimmed,
			});
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (requestId !== undefined) {
				deps.writeStdout(
					formatJsonRpcError(requestId, -32000, `Network error: ${msg}`),
				);
			} else {
				deps.writeStderr(`[mcp-stdio-http-bridge] network error: ${msg}`);
			}
			return;
		}

		const newSessionId = res.headers.get("mcp-session-id");
		if (newSessionId) {
			sessionId = newSessionId;
		}

		if (!res.ok) {
			const bodyText = (await res.text().catch(() => "")).slice(0, 500).trim();
			const detail = bodyText
				? `HTTP ${res.status}: ${bodyText}`
				: `HTTP ${res.status}`;
			if (requestId !== undefined) {
				deps.writeStdout(formatJsonRpcError(requestId, -32000, detail));
			} else {
				deps.writeStderr(`[mcp-stdio-http-bridge] ${detail}`);
			}
			return;
		}

		if (res.status === 202 || res.status === 204 || !res.body) {
			return;
		}

		const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
		if (contentType.includes("text/event-stream")) {
			const parser = new SseParser();
			const reader = res.body.getReader();
			const decoder = new TextDecoder();
			try {
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					const text = decoder.decode(value, { stream: true });
					for (const event of parser.push(text)) {
						emitJsonPayload(event);
					}
				}
				const tail = decoder.decode();
				if (tail) {
					for (const event of parser.push(tail)) {
						emitJsonPayload(event);
					}
				}
				for (const event of parser.flush()) {
					emitJsonPayload(event);
				}
			} finally {
				reader.releaseLock();
			}
			return;
		}

		const text = await res.text();
		emitJsonPayload(text);
	}

	async function close(): Promise<void> {
		if (!sessionId) return;
		const idToClose = sessionId;
		sessionId = undefined;
		try {
			await fetchFn(config.url, {
				method: "DELETE",
				headers: {
					[config.authHeaderName]: config.authHeaderValue,
					"Mcp-Session-Id": idToClose,
				},
				signal: AbortSignal.timeout(2000),
			});
		} catch {
			// セッション終了時の DELETE はベストエフォート（サーバ非対応や終了競合は無視）
		}
	}

	return {
		handleLine,
		close,
		getState: () => ({ sessionId, protocolVersion }),
	};
}

export function parseCliArgs(
	argv: string[],
	env: Record<string, string | undefined>,
): BridgeConfig {
	const [url, secretEnv, headerArg, schemeArg] = argv;
	if (!url || !secretEnv) {
		throw new Error(
			"usage: mcp-stdio-http-bridge.ts <url> <secret_env> [header] [scheme]",
		);
	}
	const token = env[secretEnv];
	if (!token) {
		throw new Error(
			`environment variable '${secretEnv}' is not set (expected placeholder from fnox proxy run)`,
		);
	}
	const authHeaderName =
		headerArg && headerArg.length > 0 ? headerArg : "Authorization";
	const scheme = schemeArg !== undefined ? schemeArg : "Bearer ";
	return {
		url,
		authHeaderName,
		authHeaderValue: `${scheme}${token}`,
	};
}

async function main(): Promise<void> {
	let config: BridgeConfig;
	try {
		config = parseCliArgs(process.argv.slice(2), process.env);
	} catch (err) {
		process.stderr.write(
			`${err instanceof Error ? err.message : String(err)}\n`,
		);
		process.exit(1);
	}

	const bridge = createBridge(config, {
		writeStdout: (line) => {
			process.stdout.write(`${line}\n`);
		},
		writeStderr: (line) => {
			process.stderr.write(`${line}\n`);
		},
	});

	let shuttingDown = false;
	const shutdown = () => {
		if (shuttingDown) return;
		shuttingDown = true;
		void bridge.close().finally(() => {
			process.exit(0);
		});
	};
	process.on("SIGTERM", shutdown);
	process.on("SIGINT", shutdown);

	const inFlight = new Set<Promise<void>>();
	const decoder = new TextDecoder();
	let buffer = "";

	const dispatch = (line: string) => {
		const task = bridge.handleLine(line).finally(() => {
			inFlight.delete(task);
		});
		inFlight.add(task);
	};

	for await (const chunk of Bun.stdin.stream()) {
		buffer += decoder.decode(chunk, { stream: true });
		while (true) {
			const nlIndex = buffer.indexOf("\n");
			if (nlIndex === -1) break;
			let line = buffer.slice(0, nlIndex);
			buffer = buffer.slice(nlIndex + 1);
			if (line.endsWith("\r")) {
				line = line.slice(0, -1);
			}
			dispatch(line);
		}
	}

	buffer += decoder.decode();
	if (buffer.trim().length > 0) {
		dispatch(buffer);
	}

	await Promise.allSettled(inFlight);
	await bridge.close();
}

if (import.meta.main) {
	void main();
}
