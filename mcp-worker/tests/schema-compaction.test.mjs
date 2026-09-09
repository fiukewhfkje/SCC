import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { compactWireSchema, compactNullableSchema } from "../src/mcp-contract.ts";
const validator = new AjvJsonSchemaValidator();
test("wire compaction preserves nullable constraints, local references and original validation", () => {
	const value = z.object({ name: z.string().min(2), count: z.number().int().min(0) });
	const schema = z.object({
		first: value.nullable(),
		second: value.nullable(),
		items: z.array(value).max(2),
		note: z.enum(["A", "B"]).nullable(),
	});
	const wire = compactWireSchema(schema);
	const check = validator.getValidator(wire["~standard"].jsonSchema.output());
	const original = validator.getValidator(
		z.toJSONSchema(schema, { target: "draft-7", io: "output" }),
	);
	const values = [
		{ first: null, second: { name: "ok", count: 1 }, items: [], note: null },
		{ first: { name: "x", count: 1 }, second: null, items: [], note: "A" },
		{ first: null, second: null, items: [], note: "C" },
		{ first: null, second: null, items: [{ name: "ok", count: -1 }], note: "A" },
		{ first: null, second: null, items: [], note: "B", extra: true },
	];
	for (const value of values) assert.equal(check(value).valid, original(value).valid);
	assert.match(JSON.stringify(wire["~standard"].jsonSchema.output()), /\$ref/);
	const constrained = {
		type: "string",
		anyOf: [{ type: "string", minLength: 2 }, { type: "null" }],
	};
	assert.deepEqual(compactNullableSchema(constrained), constrained);
});
test("primitive enum type removal is equivalent and preserves contradictory constraints", () => {
	for (const node of [
		{ type: "string", const: "A" },
		{ type: "integer", enum: [0, 1] },
		{ type: "string", enum: ["A", null] },
		{ type: "integer", enum: [0, 1.5] },
	]) {
		const original = validator.getValidator(node),
			compact = validator.getValidator(compactNullableSchema(node));
		for (const value of ["A", "B", 0, 1, 1.5, true, null, [], {}])
			assert.equal(compact(value).valid, original(value).valid);
	}
});
