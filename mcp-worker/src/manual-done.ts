export type SourceTaskReference = {
	section_id: string;
	title: string;
	due_date?: string;
};

export type ManualDoneRequest = {
	item_key?: string;
	source_task?: SourceTaskReference;
	course_name?: string;
	title?: string;
	note?: string;
};

function normalizedSourceTitle(title: string): string {
	return title
		.normalize("NFKC")
		.toLocaleLowerCase("en-US")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function normalizedDueDate(value: string | undefined): string {
	if (value === undefined) return "undated";
	const dueDate = value.trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
		throw new Error("source_task due_date must be a valid YYYY-MM-DD date");
	}
	const parsed = new Date(`${dueDate}T12:00:00Z`);
	if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== dueDate) {
		throw new Error("source_task due_date must be a valid YYYY-MM-DD date");
	}
	return dueDate;
}

export async function sourceTaskItemKey(sourceTask: SourceTaskReference): Promise<string> {
	const sectionId = sourceTask.section_id.trim();
	const normalizedTitle = normalizedSourceTitle(sourceTask.title);
	const dueDate = normalizedDueDate(sourceTask.due_date);
	if (!sectionId || !normalizedTitle)
		throw new Error("source_task requires a section_id and task title");
	const identity = JSON.stringify(["source-task-v1", sectionId, normalizedTitle, dueDate]);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
	return `source:${sectionId}:task:${dueDate}:${bytesToBase64Url(new Uint8Array(digest)).slice(0, 24)}`;
}

export async function prepareManualDoneRequest(
	input: ManualDoneRequest,
): Promise<ManualDoneRequest> {
	if (input.item_key && input.source_task) {
		throw new Error("pass item_key or source_task, not both");
	}
	if (input.item_key) {
		if (!input.item_key.trim()) throw new Error("item_key or source_task is required");
		return input;
	}
	if (!input.source_task) throw new Error("item_key or source_task is required");
	const { source_task: sourceTask, ...request } = input;
	return {
		...request,
		item_key: await sourceTaskItemKey(sourceTask),
		title: request.title ?? sourceTask.title,
	};
}
