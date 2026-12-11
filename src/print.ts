/*
 * PDF export: Obsidian renders the note into `body > .print` (not a reading
 * view, so our post-processor leaves the normal footnote markup alone). We
 * watch for that container and turn footnotes into floated margin notes,
 * Tufte-CSS style: numbered notes right, unnumbered ones (inline ^[...] and
 * ```marginnote blocks) left when that option is on.
 */
import type { SidenoteSettings } from "./settings";

const FENCE_CODE = 'pre > code[class*="language-marginnote"]';

export class PrintSupport {
	private observers: MutationObserver[] = [];

	constructor(private settings: () => SidenoteSettings) {}

	/** Watch a window's body for the export container. */
	watch(doc: Document) {
		if (this.observers.some((o) => (o as unknown as { doc?: Document }).doc === doc)) return;
		const win = doc.defaultView as (Window & typeof globalThis) | null;
		if (!win) return;
		const inner = new win.MutationObserver(() => this.scan(doc));
		const outer = new win.MutationObserver((recs) => {
			for (const r of recs)
				for (const n of Array.from(r.addedNodes))
					if (n instanceof win.HTMLElement && n.classList.contains("print")) {
						inner.observe(n, { childList: true, subtree: true });
						this.scan(doc);
					}
		});
		outer.observe(doc.body, { childList: true });
		(outer as unknown as { doc: Document }).doc = doc;
		this.observers.push(outer, inner);
	}

	destroy() {
		for (const o of this.observers) o.disconnect();
		this.observers = [];
	}

	/** Idempotent: converts whatever footnotes have rendered so far. */
	private scan(doc: Document) {
		const s = this.settings();
		if (!s.readingView) return;
		for (const root of Array.from(doc.body.querySelectorAll<HTMLElement>(":scope > .print"))) {
			const view = root.querySelector<HTMLElement>(".markdown-preview-view") ?? root;
			const left = s.marginNotesLeft;
			let n = 0;
			const numbers = new Map<string, number>();
			let anyLeft = false;
			let any = false;
			// Document order across footnote refs and note fences, for numbering.
			for (const el of Array.from(view.querySelectorAll<HTMLElement>(`sup.footnote-ref, ${FENCE_CODE}`))) {
				if (el.matches("sup.footnote-ref")) {
					const a = el.querySelector("a");
					const ref = a?.getAttr("data-footref") ?? "";
					const inline = ref.startsWith("[inline");
					let num = 0;
					let first = true;
					if (!inline) {
						first = !numbers.has(ref);
						if (first) numbers.set(ref, ++n);
						num = numbers.get(ref)!;
					}
					any = true;
					if (inline && left) anyLeft = true;
					if (el.dataset.tsnPrint) continue;
					const li = a && view.querySelector<HTMLElement>(`li[id="${CSS.escape((a.getAttr("href") ?? "").replace(/^#/, ""))}"]`);
					if (!li && first) continue; // footnote list not rendered yet; next scan
					el.dataset.tsnPrint = "1";
					if (inline) el.addClass("tsn-print-hidden");
					else if (a) a.setText(String(num));
					if (!first || !li) continue;
					const note = createSpan({ cls: ["tsn-print-note", inline && left ? "tsn-print-left" : "tsn-print-right"] });
					if (num) note.createSpan({ cls: "tsn-print-num", text: String(num) });
					for (const child of Array.from(li.childNodes)) note.appendChild(child.cloneNode(true));
					note.querySelectorAll("a.footnote-backref").forEach((b) => b.remove());
					el.insertAdjacentElement("afterend", note);
				} else {
					const pre = el.parentElement!;
					const numbered = /language-marginnotenumbered|language-marginnote-numbered/.test(el.className);
					const num = numbered ? ++n : 0;
					any = true;
					if (!numbered && left) anyLeft = true;
					if (pre.dataset.tsnPrint) continue;
					pre.dataset.tsnPrint = "1";
					const note = createDiv({ cls: ["tsn-print-note", "tsn-print-block", !numbered && left ? "tsn-print-left" : "tsn-print-right"] });
					if (num) note.createSpan({ cls: "tsn-print-num", text: String(num) });
					// Fence bodies are raw markdown; keep them readable as plain text.
					const plain = (el.textContent ?? "").replace(/\n$/, "").replace(/(\*\*|__|`)/g, "").replace(/(^|\W)[*_](\S[^*_]*?)[*_](?=\W|$)/g, "$1$2");
					for (const para of plain.split(/\n{2,}/)) note.createDiv({ cls: "tsn-print-para", text: para });
					pre.replaceWith(note);
				}
			}
			root.toggleClass("tsn-print", any);
			root.toggleClass("tsn-print-split", anyLeft);
		}
	}
}
