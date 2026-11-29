import { describe, expect, test } from "bun:test";
import {
	createBridge,
	parseCliArgs,
	SseParser,
} from "./mcp-stdio-http-bridge.ts";

describe("parseCliArgs", () => {
	test("defaults to Authorization Bearer scheme", () => {
		const cfg = parseCliArgs(
			[
				"https://api.githubcopilot.com/mcp/x/repos/readonly",
				"GITHUB_MCP_TOKEN",
			],
			{ GITHUB_MCP_TOKEN: "fnox_proxy_dummy" },
		);
		expect(cfg).toEqual({
			url: "https://api.githubcopilot.com/mcp/x/repos/readonly",
			authHeaderName: "Authorization",
			authHeaderValue: "Bearer fnox_proxy_dummy",
		});
	});

	test("supports custom header and empty scheme", () => {
		const cfg = parseCliArgs(
			["https://api.example.com/mcp", "API_KEY", "X-API-Key", ""],
			{ API_KEY: "fnox_proxy_raw" },
		);
		expect(cfg).toEqual({
			url: "https://api.example.com/mcp",
			authHeaderName: "X-API-Key",
			authHeaderValue: "fnox_proxy_raw",
		});
	});

	test("throws when secret env var is missing", () => {
		expect(() =>
			parseCliArgs(["https://api.example.com/mcp", "MISSING_TOKEN"], {}),
		).toThrow("MISSING_TOKEN");
	});
});

describe("SseParser", () => {
	test("parses chunked SSE events, comments, CRLF, and multi-line data", () => {
		const parser = new SseParser();
		const out: string[] = [];

		out.push(...parser.push(': keepalive\r\nevent: message\r\ndata: {"a":'));
		expect(out).toEqual([]);

		out.push(...parser.push("1}\r\n\r\ndata: line1\ndata: line2\n\n"));
		expect(out).toEqual(['{"a":1}', "line1\nline2"]);

		out.push(...parser.push('data: {"tail":true}'));
		expect(parser.flush()).toEqual(['{"tail":true}']);
	});
});

describe("createBridge", () => {
	test("handles SSE initialize, forwards Mcp-Session-Id & MCP-Protocol-Version, and sends DELETE on close", async () => {
		const seen: Array<{ method: string; headers: Record<string, string> }> = [];
		const stdout: string[] = [];
		const stderr: string[] = [];

		const bridge = createBridge(
			{
				url: "https://api.githubcopilot.com/mcp/x/repos/readonly",
				authHeaderName: "Authorization",
				authHeaderValue: "Bearer fnox_proxy_abc",
			},
			{
				writeStdout: (line) => stdout.push(line),
				writeStderr: (line) => stderr.push(line),
				fetchFn: async (_input, init) => {
					const method = init?.method ?? "GET";
					const headers = (init?.headers ?? {}) as Record<string, string>;
					seen.push({ method, headers: { ...headers } });

					if (method === "DELETE") {
						return new Response(null, { status: 204 });
					}

					const body = JSON.parse(String(init?.body)) as {
						id?: number;
						method?: string;
					};
					if (body.method === "initialize") {
						const encoder = new TextEncoder();
						const cleanStream = new ReadableStream({
							start(controller) {
								const payload = JSON.stringify(
									{
										jsonrpc: "2.0",
										id: 1,
										result: { protocolVersion: "2025-03-26" },
									},
									null,
									2,
								);
								const sse = `event: message\n${payload
									.split("\n")
									.map((l) => `data: ${l}`)
									.join("\n")}\n\n`;
								controller.enqueue(encoder.encode(sse.slice(0, 25)));
								controller.enqueue(encoder.encode(sse.slice(25)));
								controller.close();
							},
						});
						return new Response(cleanStream, {
							status: 200,
							headers: {
								"content-type": "text/event-stream",
								"mcp-session-id": "sess-123",
							},
						});
					}

					if (body.method === "notifications/initialized") {
						return new Response(null, { status: 202 });
					}

					return new Response(
						JSON.stringify({
							jsonrpc: "2.0",
							id: body.id,
							result: { tools: [] },
						}),
						{
							status: 200,
							headers: { "content-type": "application/json" },
						},
					);
				},
			},
		);

		await bridge.handleLine(
			JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
		);
		await bridge.handleLine(
			JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
		);
		await bridge.handleLine(
			JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
		);
		await bridge.close();

		expect(stderr).toEqual([]);
		expect(stdout).toEqual([
			'{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}',
			'{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}',
		]);

		expect(seen[0]?.headers.Authorization).toBe("Bearer fnox_proxy_abc");
		expect(seen[0]?.headers["Mcp-Session-Id"]).toBeUndefined();
		expect(seen[1]?.headers["Mcp-Session-Id"]).toBe("sess-123");
		expect(seen[1]?.headers["MCP-Protocol-Version"]).toBe("2025-03-26");
		expect(seen[2]?.headers["Mcp-Session-Id"]).toBe("sess-123");
		expect(seen[3]?.method).toBe("DELETE");
		expect(seen[3]?.headers["Mcp-Session-Id"]).toBe("sess-123");
	});

	test("returns JSON-RPC error for HTTP 401 on request, logs stderr for notification", async () => {
		const stdout: string[] = [];
		const stderr: string[] = [];

		const bridge = createBridge(
			{
				url: "https://api.example.com/mcp",
				authHeaderName: "Authorization",
				authHeaderValue: "Bearer dummy",
			},
			{
				writeStdout: (line) => stdout.push(line),
				writeStderr: (line) => stderr.push(line),
				fetchFn: async () => new Response("Unauthorized", { status: 401 }),
			},
		);

		await bridge.handleLine(
			JSON.stringify({ jsonrpc: "2.0", id: 42, method: "tools/list" }),
		);
		await bridge.handleLine(
			JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled" }),
		);

		expect(stdout).toEqual([
			'{"jsonrpc":"2.0","id":42,"error":{"code":-32000,"message":"HTTP 401: Unauthorized"}}',
		]);
		expect(stderr.length).toBe(1);
		expect(stderr[0]).toContain("HTTP 401");
	});

	test("returns JSON-RPC error on network failure without crashing", async () => {
		const stdout: string[] = [];
		const bridge = createBridge(
			{
				url: "https://api.example.com/mcp",
				authHeaderName: "Authorization",
				authHeaderValue: "Bearer dummy",
			},
			{
				writeStdout: (line) => stdout.push(line),
				writeStderr: () => {},
				fetchFn: async () => {
					throw new Error("ECONNREFUSED");
				},
			},
		);

		await bridge.handleLine(
			JSON.stringify({ jsonrpc: "2.0", id: "req-1", method: "tools/list" }),
		);
		expect(stdout).toEqual([
			'{"jsonrpc":"2.0","id":"req-1","error":{"code":-32000,"message":"Network error: ECONNREFUSED"}}',
		]);
	});
});
