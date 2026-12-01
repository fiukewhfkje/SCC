export type EncryptedGoogleGrant = {
	encrypted_refresh_token: string;
	account_email: string;
	granted_scopes: string[];
	updated_at: string;
};

export interface GoogleGrantStore {
	loadHomeGrant(): Promise<EncryptedGoogleGrant | null>;
	saveHomeGrant(grant: EncryptedGoogleGrant): Promise<void>;
}
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function asArrayBuffer(value: Uint8Array): ArrayBuffer {
	return value.slice().buffer as ArrayBuffer;
}

function bytesToBase64Url(value: Uint8Array | ArrayBuffer): string {
	const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string): Uint8Array {
	if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid_base64url");
	const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
	const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function importEncryptionKey(encodedKey: string): Promise<CryptoKey> {
	const keyBytes = base64UrlToBytes(encodedKey);
	if (keyBytes.byteLength !== 32) throw new Error("encryption_key_must_be_32_bytes");
	return crypto.subtle.importKey("raw", asArrayBuffer(keyBytes), { name: "AES-GCM" }, false, [
		"encrypt",
		"decrypt",
	]);
}

export async function encryptCredential(plaintext: string, encodedKey: string): Promise<string> {
	if (!plaintext) throw new Error("credential_required");
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv: asArrayBuffer(iv) },
		await importEncryptionKey(encodedKey),
		asArrayBuffer(textEncoder.encode(plaintext)),
	);
	return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(ciphertext)}`;
}

export async function decryptCredential(payload: string, encodedKey: string): Promise<string> {
	const [version, encodedIv, encodedCiphertext, extra] = payload.split(".");
	if (version !== "v1" || !encodedIv || !encodedCiphertext || extra !== undefined)
		throw new Error("invalid_encrypted_payload");
	const iv = base64UrlToBytes(encodedIv);
	if (iv.byteLength !== 12) throw new Error("invalid_encrypted_payload");
	const plaintext = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: asArrayBuffer(iv) },
		await importEncryptionKey(encodedKey),
		asArrayBuffer(base64UrlToBytes(encodedCiphertext)),
	);
	return textDecoder.decode(plaintext);
}

export function encodeCredentialKeyForTest(value: Uint8Array): string {
	return bytesToBase64Url(value);
}
