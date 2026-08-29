import { parseBlackboardIcs } from "../lms.ts";
import { collectorError, createCollectorResult, type CollectorResult } from "./result.ts";

export type CanvasCollectorMode = "NONE" | "ICS";

export type CanvasCollectorConfig = {
	provider: "CANVAS";
	mode: CanvasCollectorMode;
	enabled: boolean;
	schedule: null;
};

export const DEFAULT_CANVAS_COLLECTOR_CONFIG: CanvasCollectorConfig = {
	provider: "CANVAS",
	mode: "NONE",
	enabled: false,
	schedule: null,
};

export type CanvasIcsInput = {
	source_id: string;
	course_id: string;
	ics: string;
	observed_at?: string;
	previous_fingerprint?: string | null;
	previous_item_count?: number;
	default_time_zone?: string;
};

export type CanvasCollectorInput = Omit<CanvasIcsInput, "ics"> & {
	config?: CanvasCollectorConfig;
	ics?: string;
};

function source(input: Pick<CanvasIcsInput, "source_id" | "course_id">) {
	return {
		provider: "CANVAS" as const,
		source_id: input.source_id,
		scope_id: input.course_id,
		source_type: "CANVAS_ICS",
	};
}

export async function collectCanvasIcs(input: CanvasIcsInput): Promise<CollectorResult> {
	const observedAt = input.observed_at ?? new Date().toISOString();
	try {
		const parsed = parseBlackboardIcs(input.ics, input.default_time_zone);
		const items = parsed.events.map((event) => ({
			item_id: `canvas:${input.source_id}:${event.uid}`,
			kind: "CANVAS_ICS_EVENT",
			content: {
				title: event.title,
				due_at: event.due_at,
				end_at: event.end_at,
				description: event.description,
				location: event.location,
			},
			provider_metadata: {
				uid: event.uid,
				source_anchor: event.source_anchor,
				all_day: event.all_day,
				course_hints: event.course_hints,
			},
		}));
		return createCollectorResult({
			source: source(input),
			observed_at: observedAt,
			complete: true,
			disappeared: (input.previous_item_count ?? 0) > 0 && items.length === 0,
			items,
			provider_metadata: {
				mode: "ICS",
				ttl_seconds: parsed.ttl_seconds,
				warnings: parsed.warnings,
			},
			health: {
				status: "HEALTHY",
				observed_at: observedAt,
				fresh_until: new Date(
					Date.parse(observedAt) + parsed.ttl_seconds * 1_000,
				).toISOString(),
				last_modified: null,
				etag: null,
				retry_after_seconds: null,
				errors: [],
			},
			previous_fingerprint: input.previous_fingerprint,
		});
	} catch {
		return createCollectorResult({
			source: source(input),
			observed_at: observedAt,
			complete: false,
			disappeared: false,
			items: [],
			provider_metadata: { mode: "ICS" },
			health: {
				status: "PARSE_FAILURE",
				observed_at: observedAt,
				fresh_until: null,
				last_modified: null,
				etag: null,
				retry_after_seconds: null,
				errors: [collectorError("canvas_ics_parse_failed", null, false)],
			},
		});
	}
}

export async function collectCanvas(input: CanvasCollectorInput): Promise<CollectorResult | null> {
	const config = input.config ?? DEFAULT_CANVAS_COLLECTOR_CONFIG;
	if (!config.enabled || config.mode === "NONE") return null;
	if (!input.ics) {
		return collectCanvasIcs({ ...input, ics: "" });
	}
	return collectCanvasIcs({ ...input, ics: input.ics });
}
