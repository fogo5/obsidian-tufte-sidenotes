import { MarkdownPostProcessorContext, MarkdownView, TFile } from "obsidian";
import { lineRange, parseSidenotes, serializeNote, SidenoteIndex } from "./parser";
import { NoteCard, CardHost } from "./card";
import { applyContainerState, computeLayout, LayoutResult, Natural, PlaceItem, placeNotes, sameLayout, sideOf, withoutReserve } from "./layout";
import { createLayer, PluginLike } from "./livepreview";
import { applyChanges } from "./ops";
import { showNoteMenu } from "./menu";
import { EditorView } from "@codemirror/view";
import { LinkHighlighter } from "./highlight";

const BLOCK_SEL = "p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, dd, dt";

export class ReadingSupport {
	private cache = new Map<string, SidenoteIndex>();
	private overlays = new Map<MarkdownView, ReadingOverlay>();

	constructor(private plugin: PluginLike) {}

	indexFor(path: string, text: string): SidenoteIndex {
		const c = this.cache.get(path);
		if (c && c.text === text) return c;
		const idx = parseSidenotes(text);
		this.cache.set(path, idx);
		return idx;
	}

	/** Markdown post-processor: swap Obsidian's footnote markup for ours. */
	postProcess = (el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
		if (!this.plugin.settings.readingView) return;
		// Only in real reading views; embeds, popovers, LP widgets keep normal footnotes.
		const root = (ctx as unknown as { containerEl?: HTMLElement }).containerEl;
		if (!root || !root.closest(".markdown-reading-view") || root.closest(".markdown-embed, .popover")) return;
		const info = ctx.getSectionInfo(el);
		if (!info) return;
		const idx = this.indexFor(ctx.sourcePath, info.text);
		if (!idx.notes.length) return;
		const [from, to] = lineRange(idx, info.lineStart, info.lineEnd);
		const marks = idx.marks.filter((m) => m.from >= from && m.to <= to);

		// Footnote refs and inline notes: Obsidian renders both as sup.footnote-ref
		const sups = Array.from(el.querySelectorAll<HTMLElement>("sup.footnote-ref"));
		const textMarks = marks.filter((m) => m.kind !== "fence");
		const pairs: [HTMLElement, (typeof marks)[number]][] = [];
		if (sups.length === textMarks.length) sups.forEach((s, i) => pairs.push([s, textMarks[i]]));
		else {
			const fn = textMarks.filter((m) => m.kind === "footnote");
			const inl = textMarks.filter((m) => m.kind === "inline");
			for (const s of sups) {
				const ref = s.querySelector("a")?.getAttr("data-footref") ?? "";
				if (ref.startsWith("[inline")) {
					const m = inl.shift();
					if (m) pairs.push([s, m]);
				} else {
					const i = fn.findIndex((m) => m.key === "fn:" + ref);
					if (i >= 0) pairs.push([s, fn.splice(i, 1)[0]]);
				}
			}
		}
		for (const [s, m] of pairs) {
			const repl =
				m.kind === "footnote"
					? createEl("sup", { cls: "tsn-ref", text: String(m.num) })
					: createSpan({ cls: "tsn-mn-marker" });
			repl.dataset.tsnKey = m.key;
			if (m.primary) repl.dataset.tsnPrimary = "1";
			s.replaceWith(repl);
			// "^[Label.] Text" at the start of a paragraph: drop the space after the label.
			const next = repl.nextSibling;
			if (m.kind === "inline" && !repl.previousSibling && next?.nodeType === Node.TEXT_NODE)
				next.textContent = (next.textContent ?? "").replace(/^ /, "");
		}

		// Numbered fences: number at the end of this section's last block.
		for (const m of marks) {
			if (m.kind !== "fence") continue;
			const blocks = el.querySelectorAll(BLOCK_SEL);
			const host = blocks[blocks.length - 1] ?? el;
			const sup = host.createEl("sup", { cls: "tsn-ref", text: String(m.num) });
			sup.dataset.tsnKey = m.key;
			sup.dataset.tsnPrimary = "1";
		}

		// Note fences: collapse to a zero-height anchor.
		const fences = idx.notes.filter((n) => n.kind === "fence" && n.contentFrom >= from && n.contentFrom <= to);
		const pres = Array.from(el.querySelectorAll<HTMLElement>("pre")).filter((p) =>
			/language-marginnote/.test(p.querySelector("code")?.className ?? ""),
		);
		pres.forEach((pre, i) => {
			const note = fences[i];
			if (!note) return;
			const a = createDiv({ cls: "tsn-fence-anchor" });
			a.dataset.tsnKey = note.key;
			if (!idx.marks.some((m) => m.key === note.key)) a.dataset.tsnPrimary = "1";
			pre.replaceWith(a);
		});
	};

	attach(view: MarkdownView) {
		if (this.overlays.has(view)) return this.overlays.get(view)!.invalidate();
		this.overlays.set(view, new ReadingOverlay(this.plugin, this, view));
	}

	sweep() {
		for (const [view, o] of this.overlays) {
			if (!view.containerEl.isConnected) {
				o.destroy();
				this.overlays.delete(view);
			}
		}
	}

	refreshAll(file?: TFile) {
		for (const [view, o] of this.overlays) if (!file || view.file === file) (file ? o.schedule() : o.invalidate());
	}

	destroy() {
		for (const o of this.overlays.values()) o.destroy();
		this.overlays.clear();
	}
}

class ReadingOverlay {
	container: HTMLElement;
	layer: HTMLElement;
	cards = new Map<string, NoteCard>();
	inlineCards = new Set<NoteCard>();
	mode: LayoutResult | null = null;
	natural: Natural | null = null;
	needProbe = true;
	host: CardHost;
	hl: LinkHighlighter;
	private raf = 0;
	private mo: MutationObserver;
	private ro: ResizeObserver;
	private sizerRO: ResizeObserver;

	constructor(private plugin: PluginLike, private support: ReadingSupport, private view: MarkdownView) {
		const rv = view.previewMode.containerEl;
		this.container = rv.querySelector<HTMLElement>(".markdown-preview-view") ?? rv;
		this.layer = createLayer(this.container);
		const app = plugin.app;
		this.host = {
			app,
			sourcePath: () => view.file?.path ?? "",
			commit: (key, text, final) => {
				if (!final || !view.file) return;
				app.vault.process(view.file, (data) => {
					const note = parseSidenotes(data).byKey.get(key);
					if (!note) return data;
					return data.slice(0, note.contentFrom) + serializeNote(note, text) + data.slice(note.contentTo);
				});
			},
			requestLayout: () => this.schedule(),
			setActive: (key, on, reason) => this.hl.set(key, on, reason),
			settings: () => plugin.settings,
			noteFor: (key) => this.index()?.byKey.get(key),
			run: (op) => {
				if (!view.file) return;
				app.vault.process(view.file, (data) => applyChanges(data, op(data, parseSidenotes(data))));
			},
			reveal: async (key) => {
				// Switch to the editor and put the cursor in the note's source.
				await view.setState({ ...view.getState(), mode: "source" }, { history: false });
				const cm = (view.editor as unknown as { cm?: EditorView }).cm;
				const note = cm && parseSidenotes(cm.state.doc.toString()).byKey.get(key);
				if (!cm || !note) return;
				cm.dispatch({ selection: { anchor: note.contentFrom }, effects: EditorView.scrollIntoView(note.contentFrom, { y: "center" }) });
				cm.focus();
			},
			editAdjacent: (key, dir) => {
				const notes = this.index()?.notes ?? [];
				const next = notes[notes.findIndex((n) => n.key === key) + dir];
				const card = next && this.cards.get(next.key);
				if (card) {
					card.el.scrollIntoView({ block: "nearest" });
					card.startEdit();
				}
			},
		};
		this.hl = new LinkHighlighter(
			() => this.sizer,
			(key) => [this.cards.get(key)?.el],
			() => plugin.settings.hoverHighlight,
		);
		this.mo = new (this.container.win as typeof window).MutationObserver((recs) => {
			if (recs.some((r) => !this.layer.contains(r.target))) this.schedule();
		});
		this.mo.observe(this.container, { childList: true, subtree: true });
		this.ro = new (this.container.win as typeof window).ResizeObserver(() => this.schedule());
		this.ro.observe(this.container);
		// See livepreview.ts: an externally resized column needs its natural geometry re-measured.
		this.sizerRO = new (this.container.win as typeof window).ResizeObserver(() => this.invalidate());
		const sz = this.sizer;
		if (sz) this.sizerRO.observe(sz);
		this.container.addEventListener("click", this.onClick, true);
		this.container.addEventListener("mouseover", this.onMarkHover);
		this.container.addEventListener("mouseout", this.onMarkHover);
		this.container.addEventListener("contextmenu", this.onMarkMenu);
		this.schedule();
	}

	get sizer(): HTMLElement | null {
		return this.container.querySelector(".markdown-preview-sizer");
	}

	/** Re-measure the natural column too (file switched, settings changed). */
	invalidate() {
		this.needProbe = true;
		this.schedule();
	}

	schedule() {
		if (this.raf) return;
		this.raf = this.container.win.requestAnimationFrame(() => {
			this.raf = 0;
			this.layout();
		});
	}

	/** Hovering a number in the text lights up its note (and phrase). */
	private onMarkHover = (e: MouseEvent) => {
		const t = (e.target as HTMLElement).closest<HTMLElement>(".tsn-ref, .tsn-mn-marker");
		if (!t || !this.sizer?.contains(t)) return;
		const rel = e.relatedTarget as Node | null;
		if (rel && t.contains(rel)) return;
		this.hl.set(t.dataset.tsnKey!, e.type === "mouseover", "hover");
	};

	private onMarkMenu = (e: MouseEvent) => {
		const t = (e.target as HTMLElement).closest<HTMLElement>(".tsn-ref, .tsn-mn-marker");
		if (!t || !this.sizer?.contains(t)) return;
		const key = t.dataset.tsnKey!;
		const card = this.cards.get(key);
		showNoteMenu(e, this.host, key, card ? () => card.startEdit() : undefined);
	};

	private onClick = (e: MouseEvent) => {
		const t = (e.target as HTMLElement).closest<HTMLElement>(".tsn-ref, .tsn-mn-marker");
		if (!t || !this.container.contains(t)) return;
		const key = t.dataset.tsnKey!;
		e.preventDefault();
		e.stopPropagation();
		if (this.mode?.mode !== "narrow") {
			this.cards.get(key)?.reveal();
			return;
		}
		if (key.startsWith("fe:")) return; // fences are shown inline in narrow mode
		const block = (t.closest(BLOCK_SEL) as HTMLElement | null) ?? t.parentElement!;
		const next = block.nextElementSibling as HTMLElement | null;
		if (next?.hasClass("tsn-inline-wrap") && next.dataset.tsnKey === key) {
			for (const c of this.inlineCards) if (next.contains(c.el)) (c.destroy(), this.inlineCards.delete(c));
			next.remove();
			return;
		}
		const note = this.index()?.byKey.get(key);
		if (!note) return;
		const wrap = createDiv({ cls: "tsn-inline-wrap" });
		wrap.dataset.tsnKey = key;
		const card = new NoteCard(this.host, note, "inline");
		this.inlineCards.add(card);
		wrap.appendChild(card.el);
		block.insertAdjacentElement("afterend", wrap);
	};

	private index(): SidenoteIndex | null {
		const f = this.view.file;
		const text = this.view.data;
		if (!f || typeof text !== "string") return null; // view closing / not loaded
		return this.support.indexFor(f.path, text);
	}

	private layout() {
		const s = this.plugin.settings;
		const sizer = this.sizer;
		const idx = this.index();
		const visible = this.container.offsetParent !== null && this.view.getMode() === "preview";
		if (!s.readingView || !sizer || !idx || !idx.notes.length || !visible) {
			if (!visible) return; // keep state while hidden; it is cheap
			this.clear();
			return;
		}
		if (!this.layer.isConnected) this.container.appendChild(this.layer);

		// Sync cards with rendered anchors
		const anchors = new Map<string, HTMLElement>();
		for (const a of Array.from(sizer.querySelectorAll<HTMLElement>("[data-tsn-key][data-tsn-primary]"))) {
			const k = a.dataset.tsnKey!;
			if (!anchors.has(k) && idx.byKey.has(k)) anchors.set(k, a);
		}
		for (const k of anchors.keys()) {
			const note = idx.byKey.get(k)!;
			const card = this.cards.get(k);
			if (card) {
				if (!card.editing) card.update(note);
			} else {
				const c = new NoteCard(this.host, note);
				this.cards.set(k, c);
				this.layer.appendChild(c.el);
				this.ro.observe(c.el);
			}
		}
		for (const [k, c] of this.cards)
			if (!anchors.has(k) && !c.editing) {
				c.destroy();
				this.cards.delete(k);
			}
		for (const c of this.inlineCards) if (!c.el.isConnected) (c.destroy(), this.inlineCards.delete(c));

		// Geometry & mode (decided from the natural column, see layout.ts)
		const side = sideOf(this.container);
		const paneW = this.container.clientWidth;
		const column = () => {
			const br = sizer.getBoundingClientRect();
			const cs = getComputedStyle(sizer);
			return {
				br,
				left: br.left + parseFloat(cs.paddingLeft),
				right: br.right - parseFloat(cs.paddingRight),
			};
		};
		const n = this.natural;
		if (!n || n.paneW !== paneW || n.side !== side || this.needProbe) {
			this.needProbe = false;
			this.natural = withoutReserve(sizer, () => {
				const pl = this.container.getBoundingClientRect().left;
				const col = column();
				return {
					paneW,
					side,
					boxLeft: col.br.left - pl,
					boxRight: col.br.right - pl,
					contentLeft: col.left - pl,
					contentRight: col.right - pl,
				};
			});
		}
		const has = { numbered: idx.notes.some((x) => x.num > 0), unnumbered: idx.notes.some((x) => x.num === 0) };
		const res = computeLayout(this.natural!, s, has);
		const changed = !sameLayout(this.mode, res);
		this.mode = res;
		if (changed) {
			applyContainerState(this.container, sizer, res);
			this.schedule(); // re-measure with the new column
			return;
		}
		this.syncFenceCards(res.mode === "narrow", sizer, idx);
		if (res.mode === "narrow") return;

		const lr = this.layer.getBoundingClientRect();
		const items: PlaceItem[] = [];
		let order = 0;
		let minVisible = 0;
		for (const [k, a] of anchors) {
			const card = this.cards.get(k)!;
			if (!minVisible) minVisible = 2 * (parseFloat(getComputedStyle(card.el).lineHeight) || 18);
			items.push({
				card,
				top: a.getBoundingClientRect().top - lr.top,
				...card.measure(),
				order: order++,
				numbered: (idx.byKey.get(k)?.num ?? 0) > 0,
			});
		}
		const col = column();
		this.hl.apply();
		placeNotes(
			items,
			res,
			{ contentLeft: col.left, contentRight: col.right, layerLeft: lr.left, appliedReserve: res.reserve, minVisible },
			s,
		);
	}

	/** Narrow mode: block fences have no marker to tap, so show them inline. */
	private syncFenceCards(narrow: boolean, sizer: HTMLElement, idx: SidenoteIndex) {
		for (const a of Array.from(sizer.querySelectorAll<HTMLElement>(".tsn-fence-anchor"))) {
			const has = a.hasClass("tsn-inline-wrap");
			if (narrow && !has) {
				const note = idx.byKey.get(a.dataset.tsnKey!);
				if (!note) continue;
				const card = new NoteCard(this.host, note, "inline");
				this.inlineCards.add(card);
				a.addClass("tsn-inline-wrap");
				a.appendChild(card.el);
			} else if (!narrow && has) {
				for (const c of this.inlineCards) if (a.contains(c.el)) (c.destroy(), this.inlineCards.delete(c));
				a.removeClass("tsn-inline-wrap");
				a.empty();
			}
		}
	}

	clear() {
		for (const c of this.cards.values()) c.destroy();
		this.cards.clear();
		for (const c of this.inlineCards) c.destroy();
		this.inlineCards.clear();
		if (this.mode) {
			this.mode = null;
			applyContainerState(this.container, this.sizer, null);
		}
		this.needProbe = true;
	}

	destroy() {
		if (this.raf) this.container.win.cancelAnimationFrame(this.raf);
		this.mo.disconnect();
		this.ro.disconnect();
		this.sizerRO.disconnect();
		this.container.removeEventListener("click", this.onClick, true);
		this.container.removeEventListener("mouseover", this.onMarkHover);
		this.container.removeEventListener("mouseout", this.onMarkHover);
		this.container.removeEventListener("contextmenu", this.onMarkMenu);
		this.hl.destroy();
		this.clear();
		this.layer.remove();
	}
}
