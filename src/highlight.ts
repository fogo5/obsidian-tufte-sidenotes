/*
 * Links a note and its place in the text while you hover or edit it:
 *  - the in-text number (all occurrences) gets an accent pill,
 *  - the phrase leading up to it is painted with the CSS Custom Highlight API
 *    (no DOM changes, so CodeMirror never notices),
 *  - the margin note itself is emphasised.
 */

export type HighlightMode = "sentence" | "number" | "off";

const NAME = "tsn-linked";
const BLOCK = ".cm-line, p, li, td, th, h1, h2, h3, h4, h5, h6, dd, dt";
const MARK = ".tsn-ref, .tsn-mn-marker, .tsn-raw";
// Notes, plus hidden markdown syntax in Live Preview (e.g. the "> " of a quote).
const SKIP = ".tsn-note, .tsn-inline-wrap, .cm-formatting";

export class LinkHighlighter {
	private hoverKey: string | null = null;
	private editKey: string | null = null;
	private shown: { key: string; anchors: Element[]; cards: HTMLElement[]; hl: unknown; win: Window } | null = null;

	constructor(
		/** Where in-text marks live (.cm-content / .markdown-preview-sizer). */
		private root: () => HTMLElement | null,
		/** Margin note element(s) for a key. */
		private cardsFor: (key: string) => (HTMLElement | undefined)[],
		private mode: () => HighlightMode,
	) {}

	set(key: string, on: boolean, reason: "hover" | "edit") {
		if (reason === "edit") this.editKey = on ? key : this.editKey === key ? null : this.editKey;
		else this.hoverKey = on ? key : this.hoverKey === key ? null : this.hoverKey;
		this.apply();
	}

	/** (Re)apply: call after layout too, since the text DOM may have been redrawn. */
	apply() {
		const key = this.hoverKey ?? this.editKey;
		this.clear();
		const root = this.root();
		if (!key || !root || this.mode() === "off") return;
		const anchors = Array.from(root.querySelectorAll(`[data-tsn-key="${CSS.escape(key)}"]`)).filter((a) => a.matches(MARK));
		const cards = this.cardsFor(key).filter((c): c is HTMLElement => !!c);
		for (const a of anchors) a.classList.add("tsn-ref-active");
		for (const c of cards) c.classList.add("tsn-note-active");
		let hl: unknown = null;
		const win = root.ownerDocument.defaultView!;
		const primary = anchors.find((a) => (a as HTMLElement).dataset.tsnPrimary) ?? anchors[0];
		const registry = ((win as unknown as { CSS: unknown }).CSS as { highlights?: Map<string, unknown> }).highlights;
		const Highlight = (win as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
		if (this.mode() === "sentence" && primary && registry && Highlight) {
			const range = sentenceRange(primary);
			if (range) registry.set(NAME, (hl = new Highlight(range)));
		}
		this.shown = { key, anchors, cards, hl, win };
	}

	clear() {
		const s = this.shown;
		if (!s) return;
		for (const a of s.anchors) a.classList.remove("tsn-ref-active");
		for (const c of s.cards) c.classList.remove("tsn-note-active");
		const registry = ((s.win as unknown as { CSS: unknown }).CSS as { highlights?: Map<string, unknown> }).highlights;
		if (s.hl && registry?.get(NAME) === s.hl) registry.delete(NAME);
		this.shown = null;
	}

	destroy() {
		this.hoverKey = this.editKey = null;
		this.clear();
	}
}

/**
 * The phrase a mark refers to: back from the mark to the previous sentence end,
 * the previous note mark, or the start of the block.
 */
export function sentenceRange(anchor: Element): Range | null {
	const block = anchor.closest(BLOCK);
	if (!block) return null;
	let texts: Text[] = [];
	const walk = (node: Node): boolean => {
		for (const child of Array.from(node.childNodes)) {
			if (child === anchor) return true;
			if (child.nodeType === Node.TEXT_NODE) {
				texts.push(child as Text);
			} else if (child instanceof Element) {
				if (child.contains(anchor)) return walk(child);
				if (child.matches(MARK)) texts = []; // phrase starts after the previous mark
				else if (!child.matches(SKIP)) walk(child);
			}
		}
		return false;
	};
	if (!walk(block)) return null;
	const s = texts.map((t) => t.data).join("");
	let end = s.length;
	while (end > 0 && /\s/.test(s[end - 1])) end--;
	// Skip the sentence's own closing punctuation, then find the previous sentence end.
	let i = end;
	while (i > 0 && /[\s.,;:!?…)"'”’\]]/.test(s[i - 1])) i--;
	let start = 0;
	for (let j = i - 1; j >= 0; j--) {
		if (/[.!?…]/.test(s[j]) && (j + 1 >= s.length || /[\s"'”’)]/.test(s[j + 1]))) {
			start = j + 1;
			break;
		}
	}
	while (start < end && /[\s"'”’)]/.test(s[start])) start++;
	if (start >= end) return null;
	const range = anchor.ownerDocument.createRange();
	let acc = 0;
	let started = false;
	for (const t of texts) {
		const len = t.data.length;
		if (!started && start <= acc + len) {
			range.setStart(t, start - acc);
			started = true;
		}
		if (started && end <= acc + len) {
			range.setEnd(t, end - acc);
			return range;
		}
		acc += len;
	}
	return null;
}
