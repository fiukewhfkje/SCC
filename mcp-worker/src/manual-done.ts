export type SourceTaskReference = {
	section_id: string;
	title: string;
	due_date?: string;
};

export type ManualDoneRequest = {
	item_key?: string;
	source_task?: SourceTaskReference;
	linked_source_tasks?: SourceTaskReference[];
	linked_item_keys?: string[];
	equivalence_titles?: Record<string, string>;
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
	if (input.linked_source_tasks !== undefined) {
		if (!Array.isArray(input.linked_source_tasks) || input.linked_source_tasks.length > 20)
			throw new Error("at most 20 explicit linked_source_tasks are allowed");
		const { linked_source_tasks, ...rest } = input;
		const sourceKeys = await Promise.all(linked_source_tasks.map(sourceTaskItemKey));
		const keys = [...(input.linked_item_keys ?? []), ...sourceKeys];
		if (keys.length > 20) throw new Error("at most 20 completion relationships are allowed");
		return prepareManualDoneRequest({
			...rest,
			linked_item_keys: [...new Set(keys)],
			equivalence_titles: Object.fromEntries(
				linked_source_tasks.map((source, index) => [sourceKeys[index], source.title]),
			),
		});
	}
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

// Both formats encode the same Schoology section + assignment identifiers.
// This is provider identity compatibility, never a title-based relationship.
export function canonicalCompletionKey(key: string): string {
	const legacy = key.match(/^section:([^:]+):assignment:([^:]+)$/);
	return legacy ? `schoology:assignment:${legacy[1]}:${legacy[2]}` : key;
}
export function completionKeyVariants(key: string): string[] {
	const canonical = canonicalCompletionKey(key);
	const scoped = canonical.match(/^schoology:assignment:([^:]+):([^:]+)$/);
	return scoped ? [canonical, `section:${scoped[1]}:assignment:${scoped[2]}`] : [canonical];
}

// Only a provider-supplied assignment_id establishes an event relationship.
// Event IDs and assignment IDs are different; titles and dates are never identity.
export function schoologyCompletionIdentities(events: Record<string, unknown>[]) {
	const links = new Map<string, Set<string>>();
	for (const event of events) {
		if (event.type !== "assignment") continue;
		const scalarId = (value: unknown) =>
			typeof value === "string"
				? value
				: typeof value === "number" && Number.isSafeInteger(value) && value >= 0
					? String(value)
					: "";
		const section = scalarId(event.section_id);
		const assignment = scalarId(event.assignment_id);
		const eventId = scalarId(event.event_id ?? event.id);
		if (![section, assignment, eventId].every((id) => /^[A-Za-z0-9_-]{1,120}$/.test(id)))
			continue;
		const key = `schoology:event:${eventId}`;
		const targets = links.get(key) ?? new Set<string>();
		targets.add(`schoology:assignment:${section}:${assignment}`);
		links.set(key, targets);
	}
	const canonical = (key: string) => {
		const targets = links.get(key);
		return targets?.size === 1 ? [...targets][0] : canonicalCompletionKey(key);
	};
	const eventsByTarget = new Map<string, string[]>();
	for (const event of links.keys()) {
		const target = canonical(event);
		if (target === event) continue;
		const events = eventsByTarget.get(target) ?? [];
		events.push(event);
		eventsByTarget.set(target, events);
	}
	return {
		canonical,
		variants(key: string) {
			const target = canonical(key);
			return [
				...new Set([
					...completionKeyVariants(target),
					...(eventsByTarget.get(target) ?? []),
				]),
			];
		},
	};
}
