import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export function workerTestConfig(include: string[]) {
	return defineConfig({
		plugins: [
			cloudflareTest({
				remoteBindings: false, // Tests must never invoke production AI.
				wrangler: { configPath: "./wrangler.jsonc" },
			}),
		],
		test: { include },
	});
}
