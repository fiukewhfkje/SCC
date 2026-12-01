import { courseSourcePolicy } from "../course-source-policy.ts";
import {
	discoverSchoologyGoogleSources,
	selectInitialGoogleSource,
} from "./schoology-google-discovery.ts";
import { collectSchoolGoogleBridge } from "./school-google-bridge.ts";
import type { CollectorResult } from "./result.ts";
type Row = Record<string, unknown>;
const metadata = (value: unknown): Row => {
	try {
		const parsed = typeof value === "string" ? JSON.parse(value) : value;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Row)
			: {};
	} catch {
		return {};
	}
};
const active = (row: Row) => ![false, 0, "0"].includes(row.active as never);
export async function discoverInitialSchoolSources(
	input: {
		courses: Row[];
		sources: Row[];
		now: Date;
		consumer_key: string;
		consumer_secret: string;
		bridge_url: string;
		bridge_secret: string;
	},
	dependencies: {
		discover?: typeof discoverSchoologyGoogleSources;
		collect?: typeof collectSchoolGoogleBridge;
		ingest: (result: CollectorResult) => Promise<Row>;
	},
) {
	// Once-daily natural cron slot: bounded discovery, no perpetual polling writes for absent sources.
	if (input.now.getUTCHours() !== 12 || input.now.getUTCMinutes() >= 10) return [];
	const results: Row[] = [];
	if (!input.consumer_key || !input.consumer_secret || !input.bridge_url || !input.bridge_secret)
		return results;
	for (const course of input.courses.filter(
		(row) => active(row) && String(row.lms).toUpperCase() === "SCHOOLOGY",
	)) {
		const config = metadata(course.metadata_json),
			sectionId = String(config.section_id || "");
		if (!sectionId || courseSourcePolicy(sectionId, config).discovery !== "ENABLED") continue;
		if (
			input.sources.some(
				(source) =>
					source.course_id === course.course_id &&
					["DOC", "SHEET", "GOOGLE_DOC", "GOOGLE_SHEET"].includes(
						String(source.source_type).toUpperCase(),
					),
			)
		)
			continue;
		try {
			const candidates = await (dependencies.discover ?? discoverSchoologyGoogleSources)({
				sectionId,
				credentials: {
					consumer_key: input.consumer_key,
					consumer_secret: input.consumer_secret,
				},
			});
			const selected = selectInitialGoogleSource(candidates, input.now);
			if (!selected) {
				results.push({
					ok: true,
					section_id: sectionId,
					discovery_state: "NO_CONFIDENT_CANDIDATE",
				});
				continue;
			}
			const collected = await (dependencies.collect ?? collectSchoolGoogleBridge)({
				bridge_url: input.bridge_url,
				bridge_secret: input.bridge_secret,
				target: {
					source_id: `school:discovered:${sectionId}`,
					section_id: sectionId,
					file_id: selected.fileId,
					source_type: selected.sourceType,
					...(selected.sourceType === "SHEET" ? { sheet_range: "A:ZZ" } : {}),
				},
				observed_at: input.now.toISOString(),
				freshness_target_seconds: 600,
			});
			// Never configure a failed, inaccessible, or malformed first source as authoritative.
			if (!collected.complete) {
				results.push({
					ok: true,
					section_id: sectionId,
					discovery_state: "CANDIDATE_UNAVAILABLE",
				});
				continue;
			}
			collected.provider_metadata = {
				...collected.provider_metadata,
				title: selected.title,
				source_url: selected.url,
			};
			results.push({
				...(await dependencies.ingest(collected)),
				section_id: sectionId,
				discovery_state: "ADOPTED",
			});
		} catch (error) {
			if (
				error instanceof Error &&
				/\bWRITE_BUDGET_(?:EXHAUSTED|DEGRADED|STATE_INVALID|OPERATION_TOO_LARGE)\b/.test(
					error.message,
				)
			)
				throw error;
			results.push({
				ok: true,
				section_id: sectionId,
				discovery_state: "DISCOVERY_UNAVAILABLE",
			});
		}
	}
	return results;
}
