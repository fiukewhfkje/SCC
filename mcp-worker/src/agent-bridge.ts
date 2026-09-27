import {
	assessmentAcknowledgementInput,
	ASSESSMENT_ACK_INSTRUCTIONS,
} from "./assessment-acknowledgement.ts";
/** Transport and snapshot comparison only. SCC's existing planning reader owns semantics. */
import {
	agentHealth,
	agentDiagnostics,
	AGENT_FLOW,
	DIAGNOSTICS_DESCRIPTION,
	type DiagnosticReader,
} from "./agent-diagnostics.ts";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { fastContext, context as detailedContext } from "./mcp-contract.ts";
import { readBoundedText, ResponseTooLargeError } from "./collectors/response-body.ts";
import { bytesToBase64Url, hmacBase64Url } from "./apps-script-client.ts";

type Row = Record<string, unknown>;
export type AgentEnvironment = {
	SCC_AGENT_READ_TOKEN?: string;
	SCC_AGENT_RATE_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> };
};
export const MAX_CURSOR = 65536;
const date = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.optional();
export const contextInput = z.object({ from: date, to: date }).strict();
const contextViewInput = contextInput.extend({ view: z.enum(["planning", "detailed"]).optional() });
const changesInput = contextInput.extend({ cursor: z.string().max(MAX_CURSOR).optional() });
export type AssessmentWriter = (
	input: z.infer<typeof assessmentAcknowledgementInput>,
) => Promise<Row>;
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
	input: z.infer<typeof changesInput>,
) {
	const context = await reader(input.from, input.to);
	const evidence = record(context.planning_evidence);
	const sections: Row = {};
	for (const [key, value] of Object.entries(context))
		if (key !== "planning_evidence" && !operational.has(key)) sections[key] = value;
	sections.general_todos = evidence.general_todos ?? [];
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
	const changed = previous
		? [...new Set([...Object.keys(hashes), ...Object.keys(previous.sections)])]
				.sort()
				.filter((key) => hashes[key] !== previous.sections[key])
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
export function createAgentServer(
	reader: AgentReader,
	secret: string,
	instructions: string,
	diagnosticReader?: DiagnosticReader,
	assessmentWriter?: AssessmentWriter,
) {
	instructions = `${AGENT_FLOW} ${instructions}`;
	const server = new McpServer({ name: "SCC Lite Agents", version: "1.1.0" }, { instructions });
	const register = (
		name: string,
		description: string,
		schema: z.ZodObject<any>,
		fn: (input: any) => Promise<Row>,
		readOnly = true,
	) =>
		server.registerTool(
			name,
			{
				description,
				inputSchema: schema,
				annotations: {
					readOnlyHint: readOnly,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
				_meta: { securitySchemes: [{ type: "oauth2", scopes: ["scc:read"] }] },
			},
			async (input: any) => {
				try {
					const data = await fn(input);
					return {
						content: [{ type: "text" as const, text: JSON.stringify(data) }],
						structuredContent: data,
					};
				} catch {
					return {
						content: [
							{
								type: "text" as const,
								text: "SCC context temporarily unavailable. Retain your cursor; diagnostics may help classify the failure.",
							},
						],
						isError: true,
					};
				}
			},
		);
	register("get_context", instructions, contextViewInput, (input) =>
		reader(input.from, input.to, input.view),
	);
	register(
		"get_changes_since",
		"Compare canonical planning snapshots. First call/reset establishes a baseline. Never infer completion from disappearance. Keep cursor until notification handling succeeds.",
		changesInput,
		(input) => changesSince(reader, secret, input),
	);
	register(
		"health",
		`Optional health-only sanity probe: read canonical context availability and coverage; no upstream refresh. Normal briefs call get_context directly. ${AGENT_FLOW}`,
		z.object({}).strict(),
		() => agentHealth(reader),
	);
	register("diagnostics", DIAGNOSTICS_DESCRIPTION, z.object({}).strict(), () =>
		agentDiagnostics(reader, diagnosticReader),
	);
	if (assessmentWriter)
		register(
			"acknowledge_today_assessment",
			ASSESSMENT_ACK_INSTRUCTIONS,
			assessmentAcknowledgementInput,
			assessmentWriter,
			false,
		);
	return server;
}
export function agentOpenApi(origin: string, instructions: string) {
	instructions = `${AGENT_FLOW} ${instructions}`;
	const operation = (operationId: string, schema: Row) => ({
		operationId,
		description:
			operationId === "acknowledge_today_assessment"
				? ASSESSMENT_ACK_INSTRUCTIONS
				: operationId === "get_context"
					? instructions
					: operationId === "diagnostics"
						? DIAGNOSTICS_DESCRIPTION
						: "Read-only canonical SCC snapshot. Retain cursors on errors; baseline/reset is not a notification.",
		security: [{ bearerAuth: [] }],
		requestBody: { required: true, content: { "application/json": { schema } } },
		responses: {
			"200": {
				description: "Canonical SCC result",
				content: {
					"application/json": {
						schema:
							operationId === "get_context"
								? {
										anyOf: [
											z.toJSONSchema(fastContext),
											z.toJSONSchema(detailedContext),
										],
									}
								: { type: "object", additionalProperties: true },
					},
				},
			},
			"400": { description: "Invalid input" },
			"401": { description: "Invalid credential" },
			"429": { description: "Retry after 60 seconds" },
			"503": { description: "Unavailable; retain cursor" },
		},
	});
	const properties = {
		from: { type: "string", format: "date" },
		to: { type: "string", format: "date" },
	};
	return {
		openapi: "3.1.0",
		info: {
			title: "SCC Lite Agent API",
			version: "1.1.0",
			description: instructions,
		},
		servers: [{ url: origin }],
		components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } },
		paths: {
			"/agent/assessment": {
				post: operation("acknowledge_today_assessment", {
					type: "object",
					required: ["action", "token"],
					properties: {
						action: { type: "string", enum: ["ACKNOWLEDGE", "UNDO"] },
						token: { type: "string", maxLength: 8000 },
					},
					additionalProperties: false,
				}),
			},
			"/agent/context": {
				post: operation("get_context", {
					type: "object",
					properties: {
						...properties,
						view: {
							type: "string",
							enum: ["planning", "detailed"],
							default: "planning",
						},
					},
					additionalProperties: false,
				}),
			},
			"/agent/changes": {
				post: operation("get_changes_since", {
					type: "object",
					properties: {
						...properties,
						cursor: { type: "string", maxLength: MAX_CURSOR },
					},
					additionalProperties: false,
				}),
			},
			"/agent/diagnostics": {
				post: operation("diagnostics", { type: "object", additionalProperties: false }),
			},
			"/agent/health": {
				get: {
					operationId: "health",
					description: AGENT_FLOW,
					security: [{ bearerAuth: [] }],
					responses: {
						"200": { description: "Canonical context readable" },
						"503": { description: "Canonical context unavailable" },
					},
				},
			},
		},
	};
}
export async function handleAgentRequest(
	request: Request,
	env: AgentEnvironment,
	ctx: ExecutionContext,
	reader: AgentReader,
	oauth: () => Promise<boolean>,
	instructions: string,
	diagnosticReader?: DiagnosticReader,
	assessmentWriter?: AssessmentWriter,
): Promise<Response> {
	const url = new URL(request.url);
	const secret = env.SCC_AGENT_READ_TOKEN;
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
	if (url.pathname === "/agent/openapi.json" && request.method === "GET")
		return response(agentOpenApi(url.origin, instructions));
	const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? "";
	const bearerAuthorized = await tokenEqual(token, secret);
	if (!bearerAuthorized && !(await oauth()))
		return response({ error: "unauthorized" }, 401, {
			"www-authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource/agent/mcp", scope="scc:read"`,
		});
	// Existing read-only OAuth grants never gain mutation authority. Muse uses the
	// explicitly enabled dedicated bearer credential plus a server-issued capability.
	const scopedWriter = bearerAuthorized ? assessmentWriter : undefined;
	try {
		if (request.method === "POST") {
			const body = await readBoundedText(new Response(request.body), 100000);
			request = new Request(request.url, {
				method: request.method,
				headers: request.headers,
				body,
			});
		}
		if (url.pathname === "/agent/assessment" && request.method === "POST" && scopedWriter) {
			const parsed = assessmentAcknowledgementInput.safeParse(await request.json());
			if (!parsed.success) return response({ error: "invalid_input" }, 400);
			try {
				return response(await scopedWriter(parsed.data));
			} catch {
				return response(
					{
						error: "assessment_rejected",
						message:
							"Not eligible, stale context, invalid token, or changed since acknowledgement. Read fresh context; do not broaden the write.",
					},
					409,
				);
			}
		}
		if (url.pathname === "/agent/mcp")
			return await createMcpHandler(
				() =>
					createAgentServer(reader, secret, instructions, diagnosticReader, scopedWriter),
				{
					route: "/agent/mcp",
				},
			)(request, env, ctx);
		if (url.pathname === "/agent/health" && request.method === "GET") {
			return response(await agentHealth(reader));
		}
		if (
			(url.pathname === "/agent/context" ||
				url.pathname === "/agent/changes" ||
				url.pathname === "/agent/diagnostics") &&
			request.method === "POST"
		) {
			let input: unknown;
			try {
				input = await request.json();
			} catch {
				return response({ error: "invalid_json" }, 400);
			}
			if (url.pathname === "/agent/diagnostics") {
				if (!z.object({}).strict().safeParse(input).success)
					return response({ error: "invalid_input" }, 400);
				return response(await agentDiagnostics(reader, diagnosticReader));
			}
			const parsed = (
				url.pathname === "/agent/context" ? contextViewInput : changesInput
			).safeParse(input);
			if (!parsed.success) return response({ error: "invalid_input" }, 400);
			return response(
				url.pathname === "/agent/context"
					? await reader(
							parsed.data.from,
							parsed.data.to,
							"view" in parsed.data ? parsed.data.view : undefined,
						)
					: await changesSince(reader, secret, parsed.data),
			);
		}
		return response({ error: "not_found" }, 404);
	} catch (error) {
		if (error instanceof ResponseTooLargeError)
			return response({ error: "body_too_large" }, 413);
		return response(
			{ error: "context_unavailable", retryable: true, diagnostics_recommended: true },
			503,
		);
	}
}
