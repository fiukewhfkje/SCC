// Prepare an isolated read credential for `wrangler versions upload --secrets-file`.
// Does not deploy, print credentials, or modify existing SCC credentials.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
const directory = path.join(os.homedir(), ".scc-lite");
const destination = path.join(directory, "agent-credentials.json");
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
if (!fs.lstatSync(directory).isDirectory()) throw Error("Credential directory must be a directory");
const credential = JSON.stringify({ SCC_AGENT_READ_TOKEN: randomBytes(32).toString("base64url") }) + "\n";
const options = { flag: "wx", mode: 0o600 };
try {
	fs.writeFileSync(destination, credential, options);
} catch (error) {
	if (error.code !== "EEXIST") throw error;
	const stat = fs.lstatSync(destination);
	if (!stat.isFile() || stat.mode & 0o077)
		throw Error("Agent credential file must be a private regular file (0600)", { cause: error });
	if (!process.argv.includes("--rotate")) {
		console.log(`Existing credential retained: ${destination}`);
		process.exit(0);
	}
	const temp = fs.mkdtempSync(path.join(directory, ".agent-credentials-"));
	try {
		const replacement = path.join(temp, "replacement.json");
		fs.writeFileSync(replacement, credential, options);
		fs.renameSync(replacement, destination);
	} finally {
		fs.rmSync(temp, { recursive: true, force: true });
	}
}
console.log(`Private deployment credential prepared: ${destination}`);
