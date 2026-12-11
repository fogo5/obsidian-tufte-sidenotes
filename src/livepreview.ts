import { App, editorInfoField, editorLivePreviewField } from "obsidian";
import { EditorState, Extension, Range, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, PluginValue, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { mapIndex, parseSidenotes, serializeNote, SidenoteIndex } from "./parser";
import { showNoteMenu } from "./menu";
import { NoteCard, CardHost } from "./card";
import {
	applyContainerState,
	computeLayout,
	LayoutResult,
	Natural,
	PlaceItem,
	placeNotes,
	sameLayout,
	sideOf,
	withoutReserve,
} from "./layout";
import type { SidenoteSettings } from "./settings";
import { LinkHighlighter } from "./highlight";

export interface PluginLike {
	app: App;
	settings: SidenoteSettings;
}

/** Open an editor on a note: by key, or by anchor position (for freshly inserted inline notes). */
export const requestEdit = StateEffect.define<{ key?: string; anchor?: number }>();
/** Narrow mode: expand / collapse a note inline. */
export const toggleOpen = StateEffect.define<string>();
const closeAll = StateEffect.define<null>();
/** The overlay tells the state whether the pane is too narrow for a margin. */
const setNarrow = StateEffect.define<boolean>();
/** Highlight a note in the margin (navigation commands). */
export const flashNote = StateEffect.define<string>();
/** Settings changed etc. */
export const refresh = StateEffect.define<null>();

interface TsnState {
	index: SidenoteIndex;
	open: ReadonlySet<string>;
	narrow: boolean;
	decos: DecorationSet;
}

/** Stand-in when the field is missing (e.g. old widgets during a plugin reload). */
const EMPTY: TsnState = { index: parseSidenotes(""), open: new Set(), narrow: false, decos: Decoration.none };

export function isLivePreview(state: EditorState): boolean {
	return !!state.field(editorLivePreviewField, false);
}

export function livePreviewExtension(plugin: PluginLike): Extension {
	// ---------- in-text widgets ----------
	class RefWidget extends WidgetType {
		constructor(readonly num: number, readonly key: string) {
			super();
		}
		eq(o: RefWidget) {
			return o.num === this.num && o.key === this.key;
		}
		toDOM(view: EditorView) {
			const s = createEl("sup", { cls: "tsn-ref", text: String(this.num) });
			s.dataset.tsnKey = this.key;
			s.addEventListener("mousedown", (e) => {
				e.preventDefault();
				e.stopPropagation();
				onRefClick(view, this.key);
			});
			hoverLink(s, view, this.key);
			s.addEventListener("contextmenu", (e) => showNoteMenu(e, hostFor(view), this.key, () => editKey(view, this.key)));
			return s;
		}
		ignoreEvent() {
			return true;
		}
	}

	class MarkerWidget extends WidgetType {
		constructor(readonly key: string) {
			super();
		}
		eq(o: MarkerWidget) {
			return o.key === this.key;
		}
		toDOM(view: EditorView) {
			const s = createSpan({ cls: "tsn-mn-marker" });
			s.dataset.tsnKey = this.key;
			s.addEventListener("mousedown", (e) => {
				e.preventDefault();
				e.stopPropagation();
				onRefClick(view, this.key);
			});
			hoverLink(s, view, this.key);
			s.addEventListener("contextmenu", (e) => showNoteMenu(e, hostFor(view), this.key, () => editKey(view, this.key)));
			return s;
		}
		ignoreEvent() {
			return true;
		}
	}

	const inlineCards = new WeakMap<HTMLElement, NoteCard>();
	/** Narrow mode: the note expanded as a block below its line. */
	class InlineNoteWidget extends WidgetType {
		constructor(readonly key: string, readonly text: string, readonly num: number) {
			super();
		}
		eq(o: InlineNoteWidget) {
			return o.key === this.key && o.text === this.text && o.num === this.num;
		}
		toDOM(view: EditorView) {
			// Spacing via padding on an outer box: CM measures block widgets without margins.
			const outer = createDiv({ cls: "tsn-inline-block" });
			const wrap = outer.createDiv({ cls: "tsn-inline-wrap" });
			const note = tsn(view.state).index.byKey.get(this.key);
			if (note) {
				const card = new NoteCard(hostFor(view), note, "inline");
				wrap.appendChild(card.el);
				inlineCards.set(outer, card);
			}
			return outer;
		}
		updateDOM(dom: HTMLElement, view: EditorView) {
			const card = inlineCards.get(dom);
			const note = tsn(view.state).index.byKey.get(this.key);
			if (!card || !note || card.key !== this.key) return false;
			card.update(note);
			return true;
		}
		destroy(dom: HTMLElement) {
			inlineCards.get(dom)?.destroy();
		}
		ignoreEvent() {
			return true;
		}
		get estimatedHeight() {
			return 60;
		}
	}

	function hoverLink(el: HTMLElement, view: EditorView, key: string) {
		el.addEventListener("mouseenter", () => view.plugin(overlayPlugin)?.hl.set(key, true, "hover"));
		el.addEventListener("mouseleave", () => view.plugin(overlayPlugin)?.hl.set(key, false, "hover"));
	}

	function editKey(view: EditorView, key: string) {
		view.dispatch({ effects: requestEdit.of({ key }) });
	}

	function onRefClick(view: EditorView, key: string) {
		const container = view.dom.closest(".markdown-source-view");
		if (container?.hasClass("tsn-narrow")) {
			if (key.startsWith("fe:")) return; // fences are shown inline in narrow mode anyway
			view.dispatch({ effects: toggleOpen.of(key) });
		} else {
			view.plugin(overlayPlugin)?.flash(key);
		}
	}

	// ---------- state ----------
	function buildDecos(state: EditorState, index: SidenoteIndex, open: ReadonlySet<string>, narrow: boolean): DecorationSet {
		if (!plugin.settings.livePreview || !isLivePreview(state) || !index.notes.length) return Decoration.none;
		const ranges = state.selection.ranges;
		const touches = (from: number, to: number) => ranges.some((r) => r.from <= to && r.to >= from);
		// Marks reveal their source only with the cursor inside (not at the edges), so the
		// cursor can sit right after a number without it flipping to [^id].
		const inside = (from: number, to: number) => ranges.some((r) => r.from < to && r.to > from);
		const out: Range<Decoration>[] = [];

		for (const m of index.marks) {
			if (m.kind === "fence") {
				out.push(Decoration.widget({ widget: new RefWidget(m.num, m.key), side: 1 }).range(m.from));
			} else if (inside(m.from, m.to)) {
				out.push(Decoration.mark({ class: "tsn-raw", attributes: { "data-tsn-key": m.key } }).range(m.from, m.to));
			} else if (m.kind === "footnote") {
				out.push(Decoration.replace({ widget: new RefWidget(m.num, m.key) }).range(m.from, m.to));
			} else {
				// A label at the start of a line ("^[Label.] Text"): hide the space after it too.
				const line = state.doc.lineAt(m.from);
				const atStart = !state.sliceDoc(line.from, m.from).trim();
				const to = atStart && state.sliceDoc(m.to, m.to + 1) === " " ? m.to + 1 : m.to;
				out.push(Decoration.replace({ widget: new MarkerWidget(m.key) }).range(m.from, to));
			}
		}
		for (const b of index.blocks) {
			if (b.kind === "def" && !plugin.settings.hideDefinitions) continue;
			if (touches(b.from, b.to)) continue;
			const note = narrow && b.key ? index.byKey.get(b.key) : undefined;
			out.push(
				Decoration.replace({
					block: true,
					widget: note ? new InlineNoteWidget(note.key, note.text, note.num) : undefined,
				}).range(b.from, b.to),
			);
		}
		for (const key of open) {
			const note = index.byKey.get(key);
			if (!note) continue;
			const line = state.doc.lineAt(note.anchor);
			out.push(
				Decoration.widget({ widget: new InlineNoteWidget(key, note.text, note.num), block: true, side: 1 }).range(line.to),
			);
		}
		return Decoration.set(out, true);
	}

	function nextIndex(prev: SidenoteIndex, tr: Transaction): SidenoteIndex {
		const changes: { fromA: number; toA: number; fromB: number; deleted: string; inserted: string }[] = [];
		tr.changes.iterChanges((fromA, toA, fromB, _toB, ins) => {
			changes.push({ fromA, toA, fromB, deleted: tr.startState.sliceDoc(fromA, toA), inserted: ins.toString() });
		});
		const mapped =
			changes.length <= 4
				? mapIndex(prev, changes, (p, a) => tr.changes.mapPos(p, a), (p) => tr.state.doc.lineAt(p))
				: null;
		return mapped ?? parseSidenotes(tr.state.doc.toString());
	}

	const tsnState = StateField.define<TsnState>({
		create(state) {
			const index = parseSidenotes(state.doc.toString());
			return { index, open: new Set(), narrow: false, decos: buildDecos(state, index, new Set(), false) };
		},
		update(value, tr) {
			let { index, open, narrow } = value;
			let dirty = tr.docChanged || tr.selection !== undefined;
			if (tr.docChanged) index = nextIndex(index, tr);
			for (const e of tr.effects) {
				if (e.is(toggleOpen)) {
					const s = new Set(open);
					if (!s.delete(e.value)) s.add(e.value);
					open = s;
					dirty = true;
				} else if (e.is(closeAll)) {
					if (open.size) open = new Set();
					dirty = true;
				} else if (e.is(setNarrow)) {
					if (narrow !== e.value) (narrow = e.value), (dirty = true);
				} else if (e.is(refresh)) dirty = true;
			}
			if (isLivePreview(tr.state) !== isLivePreview(tr.startState)) dirty = true;
			if (!dirty) return value;
			return { index, open, narrow, decos: buildDecos(tr.state, index, open, narrow) };
		},
		provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
	});

	function tsn(state: EditorState): TsnState {
		return state.field(tsnState, false) ?? EMPTY;
	}

	// ---------- host: how cards talk back to the editor ----------
	const hosts = new WeakMap<EditorView, CardHost>();
	function hostFor(view: EditorView): CardHost {
		let h = hosts.get(view);
		if (!h) {
			h = {
				app: plugin.app,
				sourcePath: () => view.state.field(editorInfoField, false)?.file?.path ?? "",
				commit(key, text) {
					const note = tsn(view.state).index.byKey.get(key);
					if (!note) return;
					const insert = serializeNote(note, text);
					if (view.state.sliceDoc(note.contentFrom, note.contentTo) === insert) return;
					view.dispatch({ changes: { from: note.contentFrom, to: note.contentTo, insert }, userEvent: "input.tsn" });
				},
				requestLayout: () => view.plugin(overlayPlugin)?.schedule(),
				settings: () => plugin.settings,
				noteFor: (key) => tsn(view.state).index.byKey.get(key),
				run(op) {
					const text = view.state.doc.toString();
					const changes = op(text, parseSidenotes(text));
					if (changes.length) view.dispatch({ changes, userEvent: "input.tsn" });
				},
				reveal(key) {
					const note = tsn(view.state).index.byKey.get(key);
					if (!note) return;
					view.dispatch({ selection: { anchor: note.contentFrom }, effects: EditorView.scrollIntoView(note.contentFrom, { y: "center" }) });
					view.focus();
				},
				editAdjacent(key, dir) {
					const notes = tsn(view.state).index.notes;
					const i = notes.findIndex((n) => n.key === key);
					const next = notes[i + dir];
					if (!next) return void view.focus();
					view.dispatch({ effects: [requestEdit.of({ key: next.key }), EditorView.scrollIntoView(next.anchor, { y: "nearest", yMargin: 120 })] });
				},
				editEnded(card, how) {
					if (how !== "escape") return;
					// Back to the text, just after the note's mark.
					const idx = tsn(view.state).index;
					const mark = idx.marks.find((m) => m.key === card.key && m.primary);
					const note = idx.byKey.get(card.key);
					const pos = mark ? mark.to : note?.anchor;
					if (pos !== undefined && pos <= view.state.doc.length) view.dispatch({ selection: { anchor: pos } });
					view.focus();
				},
				setActive: (key, on, reason) => view.plugin(overlayPlugin)?.hl.set(key, on, reason),
			};
			hosts.set(view, h);
		}
		return h;
	}

	// ---------- the margin overlay ----------
	interface Measured {
		natural: Natural;
		has: { numbered: boolean; unnumbered: boolean };
		/** Current text column edges (viewport px), with whatever reserve is applied now. */
		contentLeft: number;
		contentRight: number;
		layerLeft: number;
		minVisible: number;
		items: PlaceItem[];
	}

	class Overlay implements PluginValue {
		layer: HTMLElement;
		cards = new Map<string, NoteCard>();
		mode: LayoutResult | null = null;
		natural: Natural | null = null;
		needProbe = true;
		pendingEdit: { key?: string; anchor?: number } | null = null;
		pendingFlash: string | null = null;
		host: CardHost;

		/** Re-layout when notes or the column change size outside a CM update (styles/images loading, resizes). */
		ro: ResizeObserver;
		sizerRO: ResizeObserver;
		hl: LinkHighlighter;

		constructor(readonly view: EditorView) {
			this.layer = createLayer(view.scrollDOM);
			this.host = hostFor(view);
			this.ro = new (view.dom.win as typeof window).ResizeObserver(() => this.schedule());
			this.ro.observe(view.scrollDOM);
			this.ro.observe(view.contentDOM);
			// The column box changing size means someone else (theme, snippet, width plugin) resized it:
			// re-measure its natural geometry. Our own padding doesn't change the box (border-box).
			this.sizerRO = new (view.dom.win as typeof window).ResizeObserver(() => {
				this.needProbe = true;
				this.schedule();
			});
			this.sizerRO.observe(this.sizer);
			this.hl = new LinkHighlighter(
				() => view.contentDOM,
				(key) => [this.cards.get(key)?.el],
				() => plugin.settings.hoverHighlight,
			);
			(view.dom as unknown as { tsnOverlay: Overlay }).tsnOverlay = this; // for debugging from the console
			this.sync();
		}

		get container(): HTMLElement | null {
			return this.view.dom.closest(".markdown-source-view");
		}

		get sizer(): HTMLElement {
			return (this.view.contentDOM.closest(".cm-sizer") as HTMLElement | null) ?? this.view.contentDOM.parentElement!;
		}

		update(u: ViewUpdate) {
			let force = false;
			for (const tr of u.transactions)
				for (const e of tr.effects) {
					if (e.is(requestEdit)) this.pendingEdit = e.value;
					if (e.is(flashNote)) this.pendingFlash = e.value;
					if (e.is(refresh)) force = this.needProbe = true;
				}
			if (u.docChanged && Math.abs(u.state.doc.length - u.startState.doc.length) > 500) this.needProbe = true;
			if (
				force ||
				this.pendingEdit ||
				this.pendingFlash ||
				u.docChanged ||
				u.viewportChanged ||
				u.geometryChanged ||
				u.heightChanged ||
				tsn(u.startState) !== tsn(u.state)
			)
				this.sync();
		}

		active(): boolean {
			return plugin.settings.livePreview && isLivePreview(this.view.state) && tsn(this.view.state).index.notes.length > 0;
		}

		sync() {
			if (!this.active()) {
				this.clear();
				return;
			}
			const { index } = tsn(this.view.state);
			const { from, to } = this.view.viewport;
			const keep = new Set<string>();
			for (const note of index.notes) {
				if (note.anchor < from || note.anchor > to) continue;
				keep.add(note.key);
				const card = this.cards.get(note.key);
				if (card) {
					if (!card.editing) card.update(note);
				} else {
					const c = new NoteCard(this.host, note);
					this.cards.set(note.key, c);
					this.layer.appendChild(c.el);
					this.ro.observe(c.el);
				}
			}
			for (const [k, c] of this.cards) {
				if (keep.has(k) || (c.editing && index.byKey.has(k))) continue;
				c.destroy();
				this.cards.delete(k);
			}
			if (this.pendingFlash) {
				const card = this.cards.get(this.pendingFlash);
				this.pendingFlash = null;
				if (card) window.setTimeout(() => card.reveal(), 0);
			}
			if (this.pendingEdit) {
				const pe = this.pendingEdit;
				const key = pe.key ?? index.notes.find((n) => n.anchor === pe.anchor)?.key;
				const card = key ? this.cards.get(key) : undefined;
				if (card) {
					this.pendingEdit = null;
					window.setTimeout(() => card.startEdit(), 0);
				}
			}
			this.schedule();
		}

		clear() {
			for (const c of this.cards.values()) c.destroy();
			this.cards.clear();
			if (this.mode) {
				this.mode = null;
				const c = this.container;
				if (c) applyContainerState(c, this.sizer, null);
				this.needProbe = true;
			}
		}

		schedule() {
			this.view.requestMeasure({ key: this, read: (v) => this.read(v), write: (m) => this.write(m) });
		}

		flash(key: string) {
			this.cards.get(key)?.reveal();
		}

		read(view: EditorView): Measured | null {
			const c = this.container;
			if (!c || !this.cards.size || !this.active()) return null;
			const paneW = view.scrollDOM.clientWidth;
			if (paneW === 0) return null; // hidden (e.g. reading view showing)
			const side = sideOf(c);
			const columnEdges = () => {
				const cr = view.contentDOM.getBoundingClientRect();
				// A left margin column goes outside the line-number gutter.
				const gl = gutterLeft(view);
				return { left: gl === null ? cr.left : Math.min(cr.left, gl), right: cr.right };
			};
			const n = this.natural;
			if (!n || n.paneW !== paneW || n.side !== side || this.needProbe) {
				this.needProbe = false;
				const sizer = this.sizer;
				this.natural = withoutReserve(sizer, () => {
					const paneLeft = view.scrollDOM.getBoundingClientRect().left;
					const br = sizer.getBoundingClientRect();
					const col = columnEdges();
					return {
						paneW,
						side,
						boxLeft: br.left - paneLeft,
						boxRight: br.right - paneLeft,
						contentLeft: col.left - paneLeft,
						contentRight: col.right - paneLeft,
					};
				});
			}
			const col = columnEdges();
			const lr = this.layer.getBoundingClientRect();
			const index = tsn(view.state).index;
			const items: PlaceItem[] = [];
			let minVisible = 0;
			for (const [key, card] of this.cards) {
				const note = index.byKey.get(key);
				if (!note) continue;
				let top: number;
				const co = note.anchor <= view.state.doc.length ? view.coordsAtPos(note.anchor, 1) : null;
				if (co) top = co.top;
				else top = view.documentTop + view.lineBlockAt(Math.min(note.anchor, view.state.doc.length)).top;
				if (!minVisible) minVisible = 2 * (parseFloat(getComputedStyle(card.el).lineHeight) || 18);
				items.push({ card, top: top - lr.top, ...card.measure(), order: note.anchor, numbered: note.num > 0 });
			}
			return {
				natural: this.natural!,
				has: { numbered: index.notes.some((x) => x.num > 0), unnumbered: index.notes.some((x) => x.num === 0) },
				contentLeft: col.left,
				contentRight: col.right,
				layerLeft: lr.left,
				minVisible,
				items,
			};
		}

		write(m: Measured | null) {
			const c = this.container;
			if (!m || !c) return;
			const s = plugin.settings;
			const res = computeLayout(m.natural, s, m.has);
			const prev = this.mode;
			const changed = !sameLayout(prev, res);
			this.mode = res;
			if (changed) applyContainerState(c, this.sizer, res);
			const narrow = res.mode === "narrow";
			if (narrow !== tsn(this.view.state).narrow)
				window.setTimeout(() => this.view.dispatch({ effects: setNarrow.of(narrow) }), 0);
			if (res.mode !== "narrow") {
				placeNotes(
					m.items,
					res,
					{
						contentLeft: m.contentLeft,
						contentRight: m.contentRight,
						layerLeft: m.layerLeft,
						appliedReserve: prev?.mode === "reserve" ? prev.reserve : { left: 0, right: 0 },
						minVisible: m.minVisible,
					},
					s,
				);
				if (prev?.mode === "narrow" && tsn(this.view.state).open.size)
					window.setTimeout(() => this.view.dispatch({ effects: closeAll.of(null) }), 0);
			}
			this.hl.apply(); // the text DOM may have been redrawn
			if (changed) this.schedule();
		}

		destroy() {
			this.hl.destroy();
			this.ro.disconnect();
			this.sizerRO.disconnect();
			this.clear();
			this.layer.remove();
		}
	}

	const overlayPlugin = ViewPlugin.fromClass(Overlay);

	return [tsnState, overlayPlugin];
}

/**
 * The absolutely positioned layer the notes live in. Positioning is inline so
 * measurements are right even before styles.css has loaded.
 */
export function createLayer(parent: HTMLElement): HTMLElement {
	const layer = parent.createDiv({ cls: "tsn-layer" });
	Object.assign(layer.style, { position: "absolute", top: "0", left: "0", width: "0", height: "0", overflow: "visible" });
	return layer;
}

function gutterLeft(view: EditorView): number | null {
	const g = view.dom.querySelector<HTMLElement>(".cm-gutters");
	if (!g) return null;
	const r = g.getBoundingClientRect();
	return r.width > 0 ? r.left : null;
}
