import { createHash } from "node:crypto";

export const SCC_CONTRACT_REVISION = "4.0.1";
export const USER_AUTHORIZATION_INSTRUCTIONS =
	'Interactive user authorization: supply user_authorization={confirmed:true, request:"the user\'s actual instruction"} on this call. A clear completion statement such as "Barron\'s is done", "mark Barron\'s done", or "that one\'s done" with an exact item in context authorizes that corresponding DONE write immediately. Referential confirmation such as "ok do it" authorizes the exact proposed action in context. No special wording or repeated confirmation is required. Resolve ambiguous targets with the user; never invent an instruction, infer completion from provider data, or supply authorization for a scheduled job.';

function stable(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(stable);
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([key, nested]) => [key, stable(nested)]),
		);
	return value;
}

export function schemaFingerprint(value: unknown) {
	return `sha256:${createHash("sha256")
		.update(JSON.stringify(stable(value)))
		.digest("hex")}`;
}
