export type AppsScriptClientEnv = {
	SCC_APPS_SCRIPT_URL: string;
	SCC_APPS_SCRIPT_SHARED_SECRET: string;
};

export function canonicalAppsScriptRequest(
	method: string,
	operation: string,
	from: string,
	to: string,
	timestamp: string,
	nonce: string,
	bodyDigest: string,
): string {
	return [method.toUpperCase(), operation, from, to, timestamp, nonce, bodyDigest].join("\n");
}

export async function sha256HexUtf8(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
	let hex = "";
	for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");
	return hex;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function hmacBase64Url(secret: string, value: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
	return bytesToBase64Url(new Uint8Array(signature));
}

export async function signedAppsScriptRequest(
	env: AppsScriptClientEnv,
	operation: string,
	options: {
		from?: string;
		to?: string;
		method?: "GET" | "POST";
		body?: unknown;
		timeoutMs?: number;
	} = {},
): Promise<any> {
	if (!env.SCC_APPS_SCRIPT_URL || !env.SCC_APPS_SCRIPT_SHARED_SECRET)
		throw new Error("Apps Script production bridge is not configured");
	const method = options.method ?? "GET";
	const from = options.from ?? "";
	const to = options.to ?? "";
	const body = options.body === undefined ? "" : JSON.stringify(options.body);
	const bodyDigest = await sha256HexUtf8(body);
	const timestamp = String(Math.floor(Date.now() / 1000));
	const nonce = crypto.randomUUID().replace(/-/g, "");
	const canonical = canonicalAppsScriptRequest(
		method,
		operation,
		from,
		to,
		timestamp,
		nonce,
		bodyDigest,
	);
	const signature = await hmacBase64Url(env.SCC_APPS_SCRIPT_SHARED_SECRET, canonical);
	const url = new URL(env.SCC_APPS_SCRIPT_URL);
	if (
		url.protocol !== "https:" ||
		url.hostname.toLowerCase() !== "script.google.com" ||
		Boolean(url.port && url.port !== "443") ||
		!/^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/i.test(url.pathname)
	)
		throw new Error("Apps Script production bridge URL is unsafe");
	for (const [key, value] of Object.entries({
		op: operation,
		from,
		to,
		ts: timestamp,
		nonce,
		sig: signature,
	}))
		url.searchParams.set(key, value);
	const response = await fetch(url.toString(), {
		method,
		headers: method === "POST" ? { "content-type": "application/json" } : undefined,
		body: method === "POST" ? body : undefined,
		signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
	});
	const raw = await response.text();
	let payload: any;
	try {
		payload = JSON.parse(raw);
	} catch {
		throw new Error(`Apps Script bridge returned HTTP ${response.status}`);
	}
	if (!response.ok || payload?.ok !== true)
		throw new Error(
			String(payload?.error || `Apps Script bridge returned HTTP ${response.status}`),
		);
	return payload;
}
