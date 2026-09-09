import test from "node:test";
import assert from "node:assert/strict";
import { SCC_TOOL_NAMES } from "../src/index.ts";
import { outputSchemas } from "../src/mcp-contract.ts";
test("trusted capture has no public inbox staging tools", () => {
	for (const name of ["get_inbox_entries", "resolve_inbox_entries", "import_captured_items"]) {
		assert.ok(!Object.values(SCC_TOOL_NAMES).includes(name));
		assert.equal(outputSchemas[name], undefined);
	}
});
