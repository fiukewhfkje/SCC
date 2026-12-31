import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export function workerTestConfig(include: string[]) {
	return defineConfig({
		plugins: [
			cloudflareTest({
				remoteBindings: false, // Tests must stay isolated from production resources.
				wrangler: { configPath: "./wrangler.example.jsonc" },
			}),
		],
		test: { include },
	});
}
