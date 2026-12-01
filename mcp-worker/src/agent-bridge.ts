/** Authentication and HTTP transport only. All tools execute the canonical registry. */
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
	canonicalTools,
	canonicalContract,
	freezeJson,
	invokeCanonicalTool,
} from "./mcp-contract.ts";
import { SCC_CONTRACT_REVISION } from "./contract-revision.ts";
import { readBoundedText, ResponseTooLargeError } from "./collectors/response-body.ts";
import { bytesToBase64Url, hmacBase64Url } from "./oauth-crypto.ts";
type Row = Record<string, unknown>;
export type AgentEnvironment = {
	SCC_AGENT_READ_TOKEN?: string;
	SCC_AGENT_RATE_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> };
};
export const MAX_CURSOR = 65536;
export type AgentReader = (
	from?: string,
	to?: string,
	view?: "planning" | "detailed",
) => Promise<Row>;
const response = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
	Response.json(data, { status, headers: { "cache-control": "no-store", ...headers } });
const record = (v: unknown): Row =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
const operational = new Set([
	"timing_ms",
	"updated_at",
	"created_at",
	"last_success_at",
	"last_attempt_at",
	"last_checked_at",
	"fetched_at",
	"captured_at",
	"checked_at",
	"age_seconds",
	"age_minutes",
]);
export function stableFacts(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(stableFacts);
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value)
				.filter(([key]) => !operational.has(key))
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([key, item]) => [key, stableFacts(item)]),
		);
	return value;
}
async function hash(value: unknown): Promise<string> {
	return bytesToBase64Url(
		new Uint8Array(
			await crypto.subtle.digest(
				"SHA-256",
				new TextEncoder().encode(JSON.stringify(stableFacts(value))),
			),
		),
	);
}
export async function tokenEqual(a: string, b: string): Promise<boolean> {
	const [left, right] = await Promise.all([hash(a), hash(b)]);
	let difference = 0;
	for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
	return difference === 0;
}
type Snapshot = {
	v: 1;
	scope: string;
	revision: string;
	sections: Record<string, string>;
	sequence: number;
	expires: number;
};
async function encodeCursor(snapshot: Snapshot, secret: string) {
	const body = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(snapshot)));
	return `${body}.${await hmacBase64Url(secret, `scc-agent-cursor-v1:${body}`)}`;
}
async function decodeCursor(cursor: string | undefined, secret: string): Promise<Snapshot | null> {
	if (!cursor || cursor.length > MAX_CURSOR) return null;
	const [body, signature, extra] = cursor.split(".");
	if (
		!body ||
		!signature ||
		extra ||
		!(await tokenEqual(signature, await hmacBase64Url(secret, `scc-agent-cursor-v1:${body}`)))
	)
		return null;
	try {
		const parsed = JSON.parse(
			new TextDecoder().decode(
				Uint8Array.from(atob(body.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
					c.charCodeAt(0),
				),
			),
		);
		return parsed.v === 1 &&
			parsed.expires > Date.now() &&
			Number.isSafeInteger(parsed.sequence) &&
			parsed.sequence >= 0 &&
			typeof parsed.revision === "string" &&
			typeof parsed.scope === "string" &&
			parsed.sections &&
			Object.values(parsed.sections).every((v) => typeof v === "string")
			? parsed
			: null;
	} catch {
		return null;
	}
}
/** Coarse, lossless section changes avoid inventing semantic identities for teacher prose. */
export async function changesSince(
	reader: AgentReader,
	secret: string,
	input: { from?: string; to?: string; cursor?: string },
) {
	const context = await reader(input.from, input.to);
	const evidence = record(context.planning_evidence);
	const sections: Row = {};
	for (const [key, value] of Object.entries(context))
		if (key !== "planning_evidence" && !operational.has(key)) sections[key] = value;
	sections.general_todos = evidence.general_todos ?? [];
	sections.general_completed_reference = evidence.general_completed_reference ?? [];
	for (const [index, value] of (Array.isArray(evidence.courses)
		? evidence.courses
		: []
	).entries()) {
		const course = record(value);
		sections[
			`course:${String(course.section_id || course.course_id || course.course_name || index)}`
		] = course;
	}
	const hashes = Object.fromEntries(
		await Promise.all(
			Object.entries(sections)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(async ([key, value]) => [key, await hash(value)]),
		),
	);
	const revision = await hash(hashes);
	const scope = JSON.stringify([input.from ?? null, input.to ?? null]);
	const decoded = await decodeCursor(input.cursor, secret);
	const previous = decoded?.scope === scope ? decoded : null;
	// Upgrade old cursors by baselining the new section while still comparing their other sections.
	const changed = previous
		? [...new Set([...Object.keys(hashes), ...Object.keys(previous.sections)])]
				.sort()
				.filter(
					(key) =>
						hashes[key] !== previous.sections[key] &&
						(key !== "general_completed_reference" ||
							Object.prototype.hasOwnProperty.call(previous.sections, key)),
				)
		: [];
	const unchanged = previous && previous.revision === revision;
	const next = unchanged
		? previous
		: {
				v: 1 as const,
				scope,
				revision,
				sections: hashes,
				sequence: (previous?.sequence ?? 0) + 1,
				expires: Date.now() + 30 * 86400000,
			};
	// Deterministic retries of a changed poll use the original cursor expiry, not request time.
	if (previous && !unchanged) next.expires = previous.expires;
	const nextCursor = unchanged ? input.cursor! : await encodeCursor(next, secret);
	if (nextCursor.length > MAX_CURSOR) throw Error("SNAPSHOT_TOO_LARGE");
	return {
		next_cursor: nextCursor,
		revision,
		has_changes: changed.length > 0,
		reset_required: Boolean(input.cursor && !previous),
		baseline: !previous,
		changes: changed.length
			? [
					{
						event_id: await hash([input.cursor, revision]),
						type: "context_changed",
						changed_sections: changed,
					},
				]
			: [],
		...(previous && !changed.length ? {} : { context }),
		polling_semantics:
			"Net changes to canonical planning context, not a mutation log. Removed/absent work is not proof of completion. Teacher evidence changes are not new assignments. A baseline/reset is not a notification. Persist next_cursor only after handling the response; deduplicate event_id.",
	};
}

export type BridgePrincipal = { sub: string; scope: string; scheduled?: boolean };
export type CanonicalServerFactory = (principal: BridgePrincipal) => McpServer;
const openApiInputs = new WeakMap<z.ZodType, z.core.JSONSchema.JSONSchema>();
const openApiOutputs = new WeakMap<z.ZodType, z.core.JSONSchema.JSONSchema>();
function openApiSchema(schema: z.ZodType, io: "input" | "output") {
	const cache = io === "input" ? openApiInputs : openApiOutputs;
	const cached = cache.get(schema);
	if (cached) return cached;
	const converted = freezeJson(z.toJSONSchema(schema, { io }));
	cache.set(schema, converted);
	return converted;
}
export function agentOpenApi(origin: string, instructions: string, server: McpServer) {
	const paths: Row = {};
	for (const tool of canonicalTools(server))
		paths[`/agent/tools/${tool.name}`] = {
			post: {
				operationId: tool.name,
				description: tool.description,
				"x-scc-kind": tool.policy.kind,
				"x-scc-scheduled-allowed": tool.policy.scheduled_allowed,
				"x-scc-contract": {
					revision: SCC_CONTRACT_REVISION,
					schema_fingerprint: tool.schemaFingerprint,
				},
				security: [{ bearerAuth: [] }],
				requestBody: {
					required: true,
					content: {
						"application/json": {
							schema: openApiSchema(tool.inputSchema, "input"),
						},
					},
				},
				responses: {
					"200": {
						description: "Canonical SCC v4 result",
						content: {
							"application/json": {
								schema: openApiSchema(tool.outputSchema, "output"),
							},
						},
					},
					"401": { description: "Invalid credential" },
					"429": { description: "Respect Retry-After" },
				},
			},
		};
	return {
		openapi: "3.1.0",
		info: {
			title: "SCC Lite Canonical API",
			version: SCC_CONTRACT_REVISION,
			description: instructions,
		},
		"x-scc-contract": canonicalContract(server),
		servers: [{ url: origin }],
		components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } },
		paths,
	};
}
export async function handleAgentRequest(
	request: Request,
	env: AgentEnvironment,
	ctx: ExecutionContext,
	oauth: () => Promise<BridgePrincipal | null>,
	instructions: string,
	factory: CanonicalServerFactory,
): Promise<Response> {
	const url = new URL(request.url),
		secret = env.SCC_AGENT_READ_TOKEN;
	if (!secret || secret.length < 43) return response({ error: "not_found" }, 404);
	if (url.protocol !== "https:") return response({ error: "https_required" }, 400);
	const origin = request.headers.get("origin");
	if (origin && origin !== url.origin) return response({ error: "invalid_origin" }, 403);
	if (!env.SCC_AGENT_RATE_LIMIT) return response({ error: "unavailable" }, 503);
	if (
		!(
			await env.SCC_AGENT_RATE_LIMIT.limit({
				key: `agent:${request.headers.get("cf-connecting-ip") || "unknown"}`,
			})
		).success
	)
		return response({ error: "rate_limited" }, 429, { "retry-after": "60" });
	const publicSchema = url.pathname === "/agent/openapi.json" && request.method === "GET";
	const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? "";
	const principal = publicSchema
		? { sub: "SCHEMA", scope: "scc:read scc:write" }
		: (await tokenEqual(token, secret))
			? { sub: "MUSE", scope: "scc:read scc:write" }
			: await oauth();
	if (!principal)
		return response({ error: "unauthorized" }, 401, {
			"www-authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource/agent/mcp"`,
		});
	const factoryForRequest = () =>
		factory({
			...principal,
			scheduled: request.headers.get("x-scc-execution-mode") === "scheduled",
		});
	if (url.pathname === "/agent/mcp")
		return createMcpHandler(factoryForRequest, { route: "/agent/mcp" })(request, env, ctx);
	let server: McpServer | undefined;
	try {
		server = factoryForRequest();
		if (publicSchema) return response(agentOpenApi(url.origin, instructions, server));
		const aliases: Record<string, string> = {
			"/agent/context": "get_context",
			"/agent/changes": "get_changes_since",
			"/agent/health": "health",
			"/agent/diagnostics": "diagnostics",
		};
		const name = url.pathname.startsWith("/agent/tools/")
			? url.pathname.slice(13)
			: aliases[url.pathname];
		if (
			!name ||
			!canonicalTools(server).some((tool) => tool.name === name) ||
			!(request.method === "POST" || (name === "health" && request.method === "GET"))
		)
			return response({ error: "not_found" }, 404);
		const input =
			request.method === "GET"
				? {}
				: JSON.parse(await readBoundedText(new Response(request.body), 100000));
		const result = await invokeCanonicalTool(server, name, input);
		return response(result.structuredContent, result.isError ? 400 : 200);
	} catch (error) {
		if (error instanceof ResponseTooLargeError)
			return response({ error: "body_too_large" }, 413);
		if (error instanceof SyntaxError) return response({ error: "invalid_json" }, 400);
		return response({ error: "operation_unavailable", retryable: true }, 503);
	} finally {
		await server?.close();
	}
}
