function normalizedWords(value: unknown): string[] {
	return String(value ?? "")
		.normalize("NFKC")
		.toLowerCase()
		.replace(/&/g, " and ")
		.replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
		.trim()
		.split(/\s+/)
		.filter(Boolean);
}

/**
 * A deliberately small, deterministic alias vocabulary for mechanically equivalent
 * coursework labels. It does not stem, use edit distance, or infer semantic similarity.
 */
export function mechanicalWorkTitleKey(value: unknown): string {
	const words = normalizedWords(value);
	const output: string[] = [];
	for (let index = 0; index < words.length; index += 1) {
		const word = words[index];
		if (word === "chapter") output.push("ch");
		else if (word === "laboratory" || word === "lab") {
			if (words[index + 1] === "activity") index += 1;
			output.push("la");
		} else output.push(word);
	}
	return output.join(" ");
}

export function exactNormalizedWorkTitle(value: unknown): string {
	return normalizedWords(value).join(" ");
}
