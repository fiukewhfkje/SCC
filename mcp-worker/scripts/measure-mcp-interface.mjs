// Local, read-only interface measurement. No provider or database calls.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index.ts";
const server = createServer({}, { sub: "interface-measure", scope: "" });
const client = new Client({ name: "interface-measure", version: "1" });
const [a, b] = InMemoryTransport.createLinkedPair();
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
try {
	await server.connect(a);
	await client.connect(b);
	const list = await client.listTools();
	const descriptions = (node) =>
		!node || typeof node !== "object"
			? 0
			: Object.entries(node).reduce(
					(sum, [key, value]) =>
						sum + (key === "description" ? bytes(value) : descriptions(value)),
					0,
				);
	console.log(
		JSON.stringify(
			{
				bytes: bytes(list),
				estimated_tokens_bytes_divided_by_four: Math.ceil(bytes(list) / 4),
				tools: list.tools
					.map((tool) => ({
						name: tool.name,
						total: bytes(tool),
						description: bytes(tool.description),
						input: bytes(tool.inputSchema),
						output: bytes(tool.outputSchema),
						schema_description_bytes:
							descriptions(tool.inputSchema) + descriptions(tool.outputSchema),
						annotations: bytes(tool.annotations ?? {}),
						metadata: bytes(tool._meta ?? {}),
					}))
					.sort((a, b) => b.total - a.total),
			},
			null,
			2,
		),
	);
} finally {
	await client.close();
	await server.close();
}
