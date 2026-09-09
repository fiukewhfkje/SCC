// Export questions and real compact evidence without leaking expected selections.
import { readFileSync } from "node:fs";
import { planningContext } from "../src/planning-context.ts";
import { compactPlanningPayload } from "../src/planning-payload.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
import { GET_CONTEXT_TOOL_DESCRIPTION } from "../src/index.ts";
const cases = JSON.parse(
	readFileSync(
		process.argv[2] ?? new URL("../tests/fixtures/reliability/semantic.json", import.meta.url),
	),
);
console.log(
	JSON.stringify(
		{
			instructions: GET_CONTEXT_TOOL_DESCRIPTION,
			response_format: {
				coverage_incomplete: "boolean: whether source coverage is incomplete",
				id: "scenario id",
				selected: ["stable actionable item IDs"],
				ambiguous: ["stable ambiguous IDs"],
				completed: ["IDs explicitly asked about and confirmed done"],
			},
			cases: await Promise.all(
				cases.map(async (c) => {
					let context = c.input;
					for (let pass = 0; pass < (c.projection_passes ?? 1); pass++)
						context = await planningContext(context);
					return {
						id: c.id,
						question: c.question,
						context: compactPlanningPayload(fastPlanningContext(context)),
					};
				}),
			),
		},
		null,
		2,
	),
);
