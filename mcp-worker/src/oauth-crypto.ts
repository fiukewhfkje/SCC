export function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(value: string): Uint8Array {
	if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid_base64url");
	const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
	const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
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

export async function constantTimeStringEqual(left: string, right: string): Promise<boolean> {
	const [leftDigest, rightDigest] = await Promise.all([
		crypto.subtle.digest("SHA-256", new TextEncoder().encode(left)),
		crypto.subtle.digest("SHA-256", new TextEncoder().encode(right)),
	]);
	const leftBytes = new Uint8Array(leftDigest);
	const rightBytes = new Uint8Array(rightDigest);
	let difference = 0;
	for (let index = 0; index < leftBytes.length; index += 1)
		difference |= leftBytes[index] ^ rightBytes[index];
	return difference === 0 && left === right;
}
