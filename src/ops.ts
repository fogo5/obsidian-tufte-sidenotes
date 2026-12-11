/*
 * Note operations as pure text edits: delete, convert between kinds, tidy.
 * Each returns non-overlapping changes in original-text coordinates, so they
 * can go straight into a CodeMirror transaction or be applied to file text.
 */
import { NoteEntry, parseSidenotes, serializeNote, SidenoteIndex } from "./parser";

export interface Change {
	from: number;
	to: number;
	insert: string;
}

export type NoteKindTarget = "footnote" | "inline" | "block" | "blockNumbered";

export function applyChanges(text: string, changes: Change[]): string {
	let out = text;
	// Back to front; at the same offset the replacement of a range goes before an insertion there,
	// so the result matches CodeMirror's (insertions land before the replaced range).
	for (const c of [...changes].sort((a, b) => b.from - a.from || b.to - a.to)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
	return out;
}

/** One change turning `a` into `b` (common prefix/suffix trimmed), so cursors map sensibly. */
export function diffChange(a: string, b: string): Change[] {
	if (a === b) return [];
	let start = 0;
	const min = Math.min(a.length, b.length);
	while (start < min && a.charCodeAt(start) === b.charCodeAt(start)) start++;
	let ea = a.length;
	let eb = b.length;
	while (ea > start && eb > start && a.charCodeAt(ea - 1) === b.charCodeAt(eb - 1)) ea--, eb--;
	return [{ from: start, to: ea, insert: b.slice(start, eb) }];
}

export function nextFootnoteId(idx: SidenoteIndex): string {
	let n = 1;
	for (const id of idx.defIds) if (/^\d+$/.test(id)) n = Math.max(n, parseInt(id) + 1);
	return String(n);
}

/** Remove an in-text mark, plus a space before it if that would leave a double space. */
function removeMark(text: string, from: number, to: number): Change {
	const lineStart = from === 0 || text[from - 1] === "\n";
	if (lineStart && text[to] === " ") to++; // "^[Label.] Text" -> "Text"
	else if (text[from - 1] === " " && (to >= text.length || /[\s.,;:!?)]/.test(text[to]))) from--;
	return { from, to, insert: "" };
}

/** Remove whole lines [from, to] incl. the newline, without leaving a double blank line. */
function removeLines(text: string, from: number, to: number): Change {
	let end = to < text.length && text[to] === "\n" ? to + 1 : to;
	const blankBefore = from === 0 || text.slice(Math.max(0, from - 2), from) === "\n\n";
	if (blankBefore && text[end] === "\n") end++;
	if (end >= text.length && from > 0 && text[from - 1] === "\n") from--; // last line: drop the preceding newline instead
	return { from, to: end, insert: "" };
}

/** Changes that append a footnote definition at the end of the document. */
function appendDefinition(text: string, id: string, body: string): Change {
	const lines = text.replace(/\s+$/, "").split("\n");
	const last = lines[lines.length - 1] ?? "";
	const afterDefs = /^ {0,3}\[\^[^\]\s]+\]:|^( {4}|\t)/.test(last);
	const trailing = text.length - text.replace(/\n+$/, "").length;
	const need = text.trim() ? (afterDefs ? 1 : 2) : 0;
	const note: NoteEntry = { key: "", kind: "footnote", num: 0, anchor: 0, text: body, contentFrom: 0, contentTo: 0, indent: "    " };
	return { from: text.length, to: text.length, insert: "\n".repeat(Math.max(0, need - trailing)) + `[^${id}]: ` + serializeNote(note, body) + "\n" };
}

/** Start / end offsets of the paragraph around `pos` (runs of non-blank lines). */
function paragraphAt(text: string, pos: number): { from: number; to: number } {
	let from = text.lastIndexOf("\n", pos - 1) + 1;
	while (from > 0) {
		const prevStart = text.lastIndexOf("\n", from - 2) + 1;
		if (!text.slice(prevStart, from - 1).trim()) break;
		from = prevStart;
	}
	let to = text.indexOf("\n", pos);
	if (to < 0) to = text.length;
	while (to < text.length) {
		let next = text.indexOf("\n", to + 1);
		if (next < 0) next = text.length;
		if (!text.slice(to + 1, next).trim()) break;
		to = next;
	}
	return { from, to };
}

function fenceText(body: string, numbered: boolean): string {
	return "```marginnote" + (numbered ? "numbered" : "") + "\n" + body.replace(/\s+$/, "") + "\n```";
}

/** Everything needed to take the note out of the text: its marks and its body block. */
function removal(text: string, idx: SidenoteIndex, note: NoteEntry): { changes: Change[]; at: number } {
	const changes: Change[] = [];
	let at = note.anchor;
	if (note.kind === "fence") {
		changes.push(removeLines(text, note.blockFrom!, note.blockTo!));
		const host = note.hostEnd !== undefined && note.hostEnd >= 0 ? note.hostEnd : -1;
		// Numbered blocks belong to the paragraph before them (their number sits there);
		// unnumbered ones to the paragraph they sit beside, after them.
		if (note.numberedFence && host >= 0) at = host;
		else if (note.anchor > note.blockTo!) at = paragraphAt(text, note.anchor).to;
		else at = host >= 0 ? host : note.anchor;
		return { changes, at };
	}
	for (const m of idx.marks) if (m.key === note.key) changes.push(removeMark(text, m.from, m.to));
	if (note.kind === "footnote") changes.push(removeLines(text, note.blockFrom!, note.blockTo!));
	return { changes, at };
}

export function deleteNote(text: string, idx: SidenoteIndex, key: string): Change[] {
	const note = idx.byKey.get(key);
	if (!note) return [];
	return removal(text, idx, note).changes;
}

export function kindOf(note: NoteEntry): NoteKindTarget {
	if (note.kind === "fence") return note.numberedFence ? "blockNumbered" : "block";
	return note.kind;
}

export function convertNote(text: string, idx: SidenoteIndex, key: string, target: NoteKindTarget): Change[] {
	const note = idx.byKey.get(key);
	if (!note || kindOf(note) === target) return [];
	const body = note.text;

	// Fence -> fence: only the info string changes.
	if (note.kind === "fence" && (target === "block" || target === "blockNumbered")) {
		const lineEnd = text.indexOf("\n", note.blockFrom!);
		return [{ from: note.blockFrom!, to: lineEnd, insert: "```marginnote" + (target === "blockNumbered" ? "numbered" : "") }];
	}

	const { changes, at } = removal(text, idx, note);
	// Where the new in-text mark goes: replace the primary mark, or insert at `at`.
	const primary = idx.marks.find((m) => m.key === key && m.primary && m.to > m.from);
	const placeMark = (insert: string) => {
		if (primary) {
			const i = changes.findIndex((c) => c.to === primary.to && c.from <= primary.from);
			if (i >= 0) changes.splice(i, 1);
			changes.push({ from: primary.from, to: primary.to, insert });
		} else changes.push({ from: at, to: at, insert });
	};

	if (target === "footnote") {
		const id = nextFootnoteId(idx);
		placeMark(`[^${id}]`);
		changes.push(appendDefinition(text, id, body));
	} else if (target === "inline") {
		placeMark("^[" + body.replace(/\s*\n\s*/g, " ").trim() + "]");
	} else {
		// Block notes sit beside the paragraph after them; numbered ones put their number at
		// the end of the paragraph before them.
		const para = paragraphAt(text, at);
		if (target === "block") changes.push({ from: para.from, to: para.from, insert: fenceText(body, false) + "\n\n" });
		else changes.push({ from: para.to, to: para.to, insert: "\n\n" + fenceText(body, true) });
	}
	return normalize(changes);
}

/** Sort, and merge changes that touch, so they form a valid change set. */
function normalize(changes: Change[]): Change[] {
	const sorted = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
	const out: Change[] = [];
	for (const c of sorted) {
		const prev = out[out.length - 1];
		if (prev && c.from < prev.to) {
			// Overlap: fold into one replacement.
			prev.insert = prev.insert + c.insert;
			prev.to = Math.max(prev.to, c.to);
		} else out.push({ ...c });
	}
	return out;
}

/**
 * Renumber footnotes 1..n in reading order and collect their definitions,
 * sorted, at the end of the note. Orphan definitions are kept (renamed if
 * their id would clash).
 */
export function tidyFootnotes(text: string): Change[] {
	const idx = parseSidenotes(text);
	const fns = idx.notes.filter((n) => n.kind === "footnote");
	if (!fns.length) return [];
	const newId = new Map<string, string>();
	fns.forEach((n, i) => newId.set(n.id!, String(i + 1)));
	const used = new Set(newId.values());
	const edits: Change[] = [];
	for (const m of idx.marks) if (m.kind === "footnote") edits.push({ from: m.from, to: m.to, insert: `[^${newId.get(m.key.slice(3))}]` });
	for (const n of fns) edits.push(removeLines(text, n.blockFrom!, n.blockTo!));
	// Orphans whose id collides with a new number get a new name.
	const orphanRe = /^ {0,3}\[\^([^\]\s]+)\]:/gm;
	for (let m; (m = orphanRe.exec(text)); ) {
		const id = m[1];
		if (newId.has(id) || !used.has(id)) continue;
		const at = m.index + m[0].indexOf("[^") + 2;
		edits.push({ from: at, to: at + id.length, insert: "orphan-" + id });
	}
	let out = applyChanges(text, normalize(edits)).replace(/\s+$/, "");
	out += "\n\n" + fns.map((n) => `[^${newId.get(n.id!)}]: ` + serializeNote(n, n.text)).join("\n") + "\n";
	return diffChange(text, out);
}
