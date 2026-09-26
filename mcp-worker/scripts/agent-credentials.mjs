// Prepare an isolated read credential for `wrangler versions upload --secrets-file`.
// Does not deploy, print credentials, or modify existing SCC credentials.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
const directory = path.join(os.homedir(), ".scc-lite");
const destination = path.join(directory, "agent-credentials.json");
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
if (fs.existsSync(destination)) {
	const stat = fs.lstatSync(destination);
	if (!stat.isFile() || stat.isSymbolicLink() || stat.mode & 0o077)
		throw Error("Agent credential file must be a private regular file (0600)");
	if (!process.argv.includes("--rotate")) {
		console.log(`Existing credential retained: ${destination}`);
		process.exit(0);
	}
}
fs.writeFileSync(
	destination,
	JSON.stringify({ SCC_AGENT_READ_TOKEN: randomBytes(32).toString("base64url") }) + "\n",
	{ mode: 0o600 },
);
console.log(`Private deployment credential prepared: ${destination}`);
