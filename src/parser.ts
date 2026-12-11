/*
 * Parses a markdown document into a sidenote index.
 *
 *   text[^id]          + [^id]: definition   -> numbered sidenote
 *   text^[inline note]                       -> unnumbered margin note
 *   ```marginnote          ... ```           -> unnumbered margin note (block)
 *   ```marginnotenumbered  ... ```           -> numbered margin note (block)
 *
 * The same index drives Live Preview (offsets into the CodeMirror doc) and
 * Reading view (offsets into the file text, mapped through section line numbers).
 */

export type NoteKind = "footnote" | "inline" | "fence";

export interface NoteEntry {
	/** Stable identity: fn:<id> | in:<ordinal> | fe:<ordinal> */
	key: string;
	kind: NoteKind;
	num: number; // 0 = unnumbered
	/** Doc offset the margin note aligns with. */
	anchor: number;
	/** Raw markdown of the note body (continuation indent removed). */
	text: string;
	/** Source range holding the body; replaced on write-back. */
	contentFrom: number;
	contentTo: number;
	/** Footnote continuation-line indent. */
	indent?: string;
	id?: string;
	/** Whole source block of the note body: footnote definition lines / fence incl. ``` lines. */
	blockFrom?: number;
	blockTo?: number;
	/** Fences: end of the preceding prose line (where a reference would go), or -1. */
	hostEnd?: number;
	/** Fences: ```marginnotenumbered */
	numberedFence?: boolean;
}

/** Something drawn in the running text: a footnote number, an inline-note marker, a fence number. */
export interface Mark {
	from: number;
	to: number; // == from for fence numbers (inserted, not replacing)
	key: string;
	kind: NoteKind;
	num: number;
	primary: boolean; // first mark for this key: the one the margin note aligns with
}

/** Whole-line ranges that are hidden in Live Preview (used definitions, note fences). */
export interface HiddenBlock {
	from: number;
	to: number;
	kind: "def" | "fence";
	/** Note key, for fences (never merged). */
	key?: string;
}

export interface SidenoteIndex {
	text: string;
	notes: NoteEntry[];
	byKey: Map<string, NoteEntry>;
	marks: Mark[];
	blocks: HiddenBlock[];
	lineStarts: number[];
	/** All footnote ids that have a definition (used or not). */
	defIds: Set<string>;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)/;
const DEF_RE = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?/;
const REF_RE = /\[\^([^\]\s]+)\]/y;
const NOTE_FENCES: Record<string, boolean> = {
	marginnote: false,
	marginnotenumbered: true,
	"marginnote-numbered": true,
};

interface Line {
	from: number;
	to: number;
	text: string;
}

interface RawDef {
	id: string;
	lineFrom: number;
	lineTo: number;
	contentFrom: number;
	contentTo: number;
	text: string;
	indent: string;
}

interface RawFence {
	numbered: boolean;
	openFrom: number;
	closeTo: number;
	contentFrom: number;
	contentTo: number; // start of the closing line (body incl. trailing newline)
	text: string;
	/** Index of the opening line. */
	openLine: number;
	closeLine: number;
}

interface RawRef {
	from: number;
	to: number;
	id: string;
}

interface RawInline {
	from: number;
	to: number;
	contentFrom: number;
	contentTo: number;
	text: string;
}

const EMPTY_INDEX: SidenoteIndex = {
	text: "",
	notes: [],
	byKey: new Map(),
	marks: [],
	blocks: [],
	lineStarts: [0],
	defIds: new Set(),
};

export function parseSidenotes(text: string): SidenoteIndex {
	// Cheap bail-out: no syntax we care about at all.
	if (!text.includes("[^") && !text.includes("^[") && !/marginnote/i.test(text)) {
		return { ...EMPTY_INDEX, text, lineStarts: lineStartsOf(text) };
	}

	const lines: Line[] = [];
	{
		let pos = 0;
		for (const t of text.split("\n")) {
			lines.push({ from: pos, to: pos + t.length, text: t });
			pos += t.length + 1;
		}
	}
	const lineStarts = lines.map((l) => l.from);

	const defs = new Map<string, RawDef>();
	const fences: RawFence[] = [];
	const refs: RawRef[] = [];
	const inlines: RawInline[] = [];
	/** Lines that are plain prose (eligible for inline scanning and as fence-number hosts). */
	const isText: boolean[] = new Array(lines.length).fill(false);

	let i = 0;
	// Frontmatter
	if (lines.length && lines[0].text === "---") {
		for (let j = 1; j < lines.length; j++) {
			if (lines[j].text === "---" || lines[j].text === "...") {
				i = j + 1;
				break;
			}
		}
	}

	let inComment = false;
	for (; i < lines.length; i++) {
		const line = lines[i];
		const t = line.text;

		if (inComment) {
			if (countOccurrences(t, "%%") % 2 === 1) inComment = false;
			continue;
		}

		// Fenced code (ours or anyone's)
		const fm = FENCE_OPEN.exec(t);
		if (fm) {
			const fenceStr = fm[1];
			const lang = (fm[2] || "").toLowerCase();
			let close = -1;
			for (let j = i + 1; j < lines.length; j++) {
				const c = lines[j].text.trim();
				if (c.length >= fenceStr.length && c[0] === fenceStr[0] && /^(`+|~+)$/.test(c) && /^ {0,3}\S/.test(lines[j].text)) {
					close = j;
					break;
				}
			}
			if (close === -1) break; // unclosed fence: the rest of the doc is code
			if (lang in NOTE_FENCES) {
				const body = lines.slice(i + 1, close).map((l) => l.text);
				fences.push({
					numbered: NOTE_FENCES[lang],
					openFrom: line.from,
					closeTo: lines[close].to,
					contentFrom: line.to + 1,
					contentTo: lines[close].from,
					text: body.join("\n"),
					openLine: i,
					closeLine: close,
				});
			}
			i = close;
			continue;
		}

		// Display math
		if (/^\s*\$\$/.test(t)) {
			const rest = t.trim().slice(2);
			if (rest.includes("$$")) continue; // single-line $$...$$
			let j = i + 1;
			while (j < lines.length && !lines[j].text.includes("$$")) j++;
			i = j;
			continue;
		}

		// Footnote definition (+ indented continuation lines)
		const dm = DEF_RE.exec(t);
		if (dm) {
			const id = dm[1];
			const contentFrom = line.from + dm[0].length;
			const parts = [t.slice(dm[0].length)];
			let last = i;
			let indent = "";
			let j = i + 1;
			while (j < lines.length) {
				const lt = lines[j].text;
				const im = /^( {4}|\t)/.exec(lt);
				if (im) {
					if (!indent) indent = im[1];
					for (let k = last + 1; k < j; k++) parts.push(""); // blank lines inside
					parts.push(lt.slice(im[1].length));
					last = j;
					j++;
				} else if (lt.trim() === "") {
					j++; // maybe blank lines followed by more continuation
				} else break;
			}
			if (!defs.has(id)) {
				defs.set(id, {
					id,
					lineFrom: line.from,
					lineTo: lines[last].to,
					contentFrom,
					contentTo: lines[last].to,
					text: parts.join("\n"),
					indent: indent || "    ",
				});
			}
			i = last;
			continue;
		}

		// Comment block start (odd number of %% opens a multi-line comment)
		const masks = maskRanges(t);
		if (masks.openComment) {
			inComment = true;
		}

		if (t.trim() !== "") isText[i] = true;
		scanInline(t, line.from, masks.ranges, refs, inlines);
	}

	// ----- Build index -----
	const notes: NoteEntry[] = [];
	const marks: Mark[] = [];

	type Ev =
		| { pos: number; type: "ref"; ref: RawRef }
		| { pos: number; type: "inline"; inl: RawInline; ord: number }
		| { pos: number; type: "fence"; fence: RawFence; ord: number };
	const events: Ev[] = [];
	for (const r of refs) if (defs.has(r.id)) events.push({ pos: r.from, type: "ref", ref: r });
	inlines.forEach((inl, ord) => events.push({ pos: inl.from, type: "inline", inl, ord }));
	fences.forEach((fence, ord) => {
		events.push({ pos: fence.openFrom, type: "fence", fence, ord });
	});
	events.sort((a, b) => a.pos - b.pos);

	let n = 0;
	const fnNums = new Map<string, number>();
	for (const ev of events) {
		if (ev.type === "ref") {
			const { id, from, to } = ev.ref;
			const key = "fn:" + id;
			let num = fnNums.get(id);
			const primary = num === undefined;
			if (num === undefined) {
				num = ++n;
				fnNums.set(id, num);
				const d = defs.get(id)!;
				notes.push({
					key,
					kind: "footnote",
					num,
					anchor: from,
					text: d.text,
					contentFrom: d.contentFrom,
					contentTo: d.contentTo,
					indent: d.indent,
					id,
					blockFrom: d.lineFrom,
					blockTo: d.lineTo,
				});
			}
			marks.push({ from, to, key, kind: "footnote", num, primary });
		} else if (ev.type === "inline") {
			const key = "in:" + ev.ord;
			const { from, to, contentFrom, contentTo, text: body } = ev.inl;
			notes.push({ key, kind: "inline", num: 0, anchor: from, text: body, contentFrom, contentTo });
			marks.push({ from, to, key, kind: "inline", num: 0, primary: true });
		} else {
			const f = ev.fence;
			const key = "fe:" + ev.ord;
			let anchor: number;
			let num = 0;
			// The preceding prose line, if any (numbered fences put their number at its end).
			let host = -1;
			for (let k = f.openLine - 1; k >= 0; k--) {
				if (lines[k].text.trim() === "") continue;
				if (isText[k]) host = k;
				break;
			}
			if (f.numbered) {
				num = ++n;
				if (host >= 0) {
					anchor = lines[host].to;
					marks.push({ from: anchor, to: anchor, key, kind: "fence", num, primary: true });
				} else anchor = f.openFrom;
			} else {
				// Aligns with whatever follows the fence.
				anchor = f.openFrom;
				for (let k = f.closeLine + 1; k < lines.length; k++) {
					if (lines[k].text.trim() !== "") {
						anchor = lines[k].from;
						break;
					}
				}
			}
			notes.push({
				key,
				kind: "fence",
				num,
				anchor,
				text: f.text,
				contentFrom: f.contentFrom,
				contentTo: f.contentTo,
				blockFrom: f.openFrom,
				blockTo: f.closeTo,
				hostEnd: host >= 0 ? lines[host].to : -1,
				numberedFence: f.numbered,
			});
		}
	}
	marks.sort((a, b) => a.from - b.from || a.to - b.to);

	// Hidden blocks: used definitions + note fences, merged across blank lines.
	const raw: HiddenBlock[] = [];
	for (const id of fnNums.keys()) {
		const d = defs.get(id)!;
		raw.push({ from: d.lineFrom, to: d.lineTo, kind: "def" });
	}
	fences.forEach((f, ord) => {
		// Also hide the blank line after the fence, so a hidden fence doesn't leave a double gap.
		let to = f.closeTo;
		const next = f.closeLine + 1;
		if (next + 1 < lines.length && lines[next].text.trim() === "" && f.openLine > 0 && lines[f.openLine - 1].text.trim() === "")
			to = lines[next].to;
		raw.push({ from: f.openFrom, to, kind: "fence", key: "fe:" + ord });
	});
	raw.sort((a, b) => a.from - b.from);
	const blocks: HiddenBlock[] = [];
	for (const b of raw) {
		const prev = blocks[blocks.length - 1];
		if (prev && b.kind === "def" && prev.kind === "def" && /^\s*$/.test(text.slice(prev.to, b.from))) prev.to = Math.max(prev.to, b.to);
		else blocks.push({ ...b });
	}

	const byKey = new Map(notes.map((nt) => [nt.key, nt] as const));
	return { text, notes, byKey, marks, blocks, lineStarts, defIds: new Set(defs.keys()) };
}

/** Text to write back into the source range for a note body. */
export function serializeNote(note: NoteEntry, body: string): string {
	switch (note.kind) {
		case "footnote": {
			const ind = note.indent || "    ";
			return body
				.replace(/\s+$/, "")
				.split("\n")
				.map((l, i) => (i === 0 || l.trim() === "" ? (i === 0 ? l : "") : ind + l))
				.join("\n");
		}
		case "inline":
			return body.replace(/\s*\n\s*/g, " ");
		case "fence": {
			const b = body.replace(/\s+$/, "");
			return b ? b + "\n" : "";
		}
	}
}

export function lineStartsOf(text: string): number[] {
	const out = [0];
	for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) out.push(i + 1);
	return out;
}

/** Offset range of lines [lineStart, lineEnd] (inclusive). */
export function lineRange(index: SidenoteIndex, lineStart: number, lineEnd: number): [number, number] {
	const ls = index.lineStarts;
	const from = ls[Math.min(lineStart, ls.length - 1)] ?? 0;
	const to = lineEnd + 1 < ls.length ? ls[lineEnd + 1] - 1 : index.text.length;
	return [from, to];
}

function countOccurrences(s: string, sub: string): number {
	let c = 0;
	for (let i = s.indexOf(sub); i !== -1; i = s.indexOf(sub, i + sub.length)) c++;
	return c;
}

/** Ranges of a line that must not be scanned: inline code spans and %% comments %%. */
function maskRanges(t: string): { ranges: [number, number][]; openComment: boolean } {
	const ranges: [number, number][] = [];
	let openComment = false;
	let i = 0;
	while (i < t.length) {
		const ch = t[i];
		if (ch === "\\") {
			i += 2;
			continue;
		}
		if (ch === "`") {
			let n = 1;
			while (t[i + n] === "`") n++;
			const ticks = "`".repeat(n);
			let j = t.indexOf(ticks, i + n);
			while (j !== -1 && t[j + n] === "`") j = t.indexOf(ticks, j + n + 1);
			if (j === -1) {
				i += n;
				continue;
			}
			ranges.push([i, j + n]);
			i = j + n;
			continue;
		}
		if (ch === "%" && t[i + 1] === "%") {
			const j = t.indexOf("%%", i + 2);
			if (j === -1) {
				ranges.push([i, t.length]);
				openComment = true;
				break;
			}
			ranges.push([i, j + 2]);
			i = j + 2;
			continue;
		}
		i++;
	}
	return { ranges, openComment };
}

function scanInline(t: string, base: number, masks: [number, number][], refs: RawRef[], inlines: RawInline[]) {
	let m = 0;
	let i = 0;
	while (i < t.length) {
		while (m < masks.length && masks[m][1] <= i) m++;
		if (m < masks.length && masks[m][0] <= i) {
			i = masks[m][1];
			continue;
		}
		const ch = t[i];
		if (ch === "\\") {
			i += 2;
			continue;
		}
		if (ch === "[" && t[i + 1] === "^") {
			REF_RE.lastIndex = i;
			const rm = REF_RE.exec(t);
			if (rm) {
				refs.push({ from: base + i, to: base + i + rm[0].length, id: rm[1] });
				i += rm[0].length;
				continue;
			}
		}
		if (ch === "^" && t[i + 1] === "[") {
			let depth = 0;
			let j = i + 1;
			for (; j < t.length; j++) {
				const c = t[j];
				if (c === "\\") {
					j++;
					continue;
				}
				if (c === "[") depth++;
				else if (c === "]" && --depth === 0) break;
			}
			if (j < t.length) {
				inlines.push({
					from: base + i,
					to: base + j + 1,
					contentFrom: base + i + 2,
					contentTo: base + j,
					text: t.slice(i + 2, j),
				});
				i = j + 1;
				continue;
			}
		}
		i++;
	}
}

/**
 * Fast path for typing: if no change can affect sidenote syntax, shift the
 * existing index instead of re-parsing the whole document. Returns null when a
 * full parse is needed.
 *
 * `changes` lists [fromA, toA, deletedText, insertedText] in old-doc coordinates;
 * `map(pos, assoc)` maps old positions to new ones. `lineTextAt(posB)` returns the
 * new doc's line containing posB (to reject edits in a line's leading indentation
 * or on fence/definition lines).
 */
const UNSAFE_CHARS = /[[\]^`~$%\\\n\r]/;
export function mapIndex(
	index: SidenoteIndex,
	changes: { fromA: number; toA: number; fromB: number; deleted: string; inserted: string }[],
	map: (pos: number, assoc: -1 | 1) => number,
	lineAt: (posB: number) => { from: number; text: string },
): SidenoteIndex | null {
	for (const c of changes) {
		if (UNSAFE_CHARS.test(c.deleted) || UNSAFE_CHARS.test(c.inserted)) return null;
		// Touching any range we track (note bodies, marks, hidden blocks) changes the index.
		for (const n of index.notes) if (c.fromA <= n.contentTo && c.toA >= n.contentFrom) return null;
		for (const m of index.marks) if (c.fromA <= m.to && c.toA >= m.from) return null;
		for (const b of index.blocks) if (c.fromA <= b.to && c.toA >= b.from) return null;
		const line = lineAt(c.fromB);
		// The characters either side of the edit become neighbours: deleting the "e" in "^e[" makes "^[",
		// typing between "\\" and "]" un-escapes the bracket. Re-parse if either side is syntax.
		const at = c.fromB - line.from;
		const edges = (line.text[at - 1] ?? "") + (line.text[at + c.inserted.length] ?? "");
		if (UNSAFE_CHARS.test(edges)) return null;
		// Leading whitespace decides indentation (continuations, fences); fence / def lines are structural.
		if (!line.text.slice(0, c.fromB - line.from).trim()) return null;
		// Lines that may be structural (fences, math, definitions, frontmatter): always re-parse.
		if (/^\s*[`~$[-]/.test(line.text)) return null;
		// Inside an unclosed "[^..." a space decides whether it is a footnote reference.
		const before = line.text.slice(0, c.fromB - line.from);
		const open = before.lastIndexOf("[^");
		if (open >= 0 && before.indexOf("]", open) === -1) return null;
	}
	const notes = index.notes.map((n) => ({
		...n,
		anchor: map(n.anchor, 1),
		contentFrom: map(n.contentFrom, 1),
		contentTo: map(n.contentTo, -1),
		blockFrom: n.blockFrom === undefined ? undefined : map(n.blockFrom, 1),
		blockTo: n.blockTo === undefined ? undefined : map(n.blockTo, -1),
		hostEnd: n.hostEnd === undefined || n.hostEnd < 0 ? n.hostEnd : map(n.hostEnd, 1),
	}));
	return {
		text: "", // not maintained on the fast path (Live Preview doesn't need it)
		notes,
		byKey: new Map(notes.map((n) => [n.key, n] as const)),
		marks: index.marks.map((m) => ({ ...m, from: map(m.from, 1), to: map(m.to, m.to === m.from ? 1 : -1) })),
		blocks: index.blocks.map((b) => ({ ...b, from: map(b.from, 1), to: map(b.to, -1) })),
		lineStarts: [],
		defIds: index.defIds,
	};
}
