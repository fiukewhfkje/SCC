// Reproject a captured detailed MCP response without writes or provider calls.
import fs from "node:fs";
import { planningContext } from "../src/planning-context.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
import { outputSchemas } from "../src/mcp-contract.ts";
const captured = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const detail = captured.detailed.structuredContent.data;
// Reconstruct only fields renamed by the old presentation adapter; provider facts remain unchanged.
const input = {
	...detail,
	source_context: [...detail.source_context, ...detail.historical_source_context],
	schoology: {
		...detail.schoology,
		courses: detail.schoology.courses.map((course) => ({
			...course,
			assignments: course.assignments.map((item) => ({
				...item,
				due: item.provider_metadata.source_due,
			})),
		})),
	},
	college: {
		...detail.college,
		work_items: detail.college.work_items.map((item) => ({
			...item,
			status: item.completion_state === "DONE" ? "DONE" : "NOT_DONE",
			canonical_status: item.record_state,
		})),
	},
};
const planned = await planningContext(input, true);
const data = fastPlanningContext(planned);
const envelope = { ...captured.planning.structuredContent, data };
const validation = outputSchemas.get_context.safeParse(envelope);
if (!validation.success) throw new Error(JSON.stringify(validation.error.issues));
const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
const categories = {};
for (const course of data.planning_evidence.courses)
	for (const [key, value] of Object.entries(course))
		categories[key] = (categories[key] ?? 0) + bytes(value);
console.log(
	JSON.stringify(
		{
			before: bytes(captured.planning),
			after: bytes({ ...captured.planning, structuredContent: envelope }),
			sections: categories,
			completed_reference_count: data.planning_evidence.courses.reduce(
				(n, c) => n + (c.completed_reference?.length ?? 0),
				0,
			),
			schema_valid: true,
		},
		null,
		2,
	),
);
