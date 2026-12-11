import { App, Component, Keymap, MarkdownRenderer, moment, TFile } from "obsidian";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import type { NoteEntry, SidenoteIndex } from "./parser";
import type { Change } from "./ops";
import type { SidenoteSettings } from "./settings";
import { miniEditorExtensions } from "./minieditor";
import { showNoteMenu } from "./menu";

export type EditEnd = "escape" | "blur" | "tab";

export interface CardHost {
	app: App;
	sourcePath(): string;
	settings(): SidenoteSettings;
	/** Current index entry for a key. */
	noteFor(key: string): NoteEntry | undefined;
	/** Apply a text operation (delete / convert / ...) to the note's file. */
	run(op: (text: string, idx: SidenoteIndex) => Change[]): void;
	/** Show the note's markdown source in the editor. */
	reveal(key: string): void;
	/** Tab / Shift+Tab from the margin editor: edit the next / previous note. */
	editAdjacent?(key: string, dir: 1 | -1): void;
	/** Body changed while editing. `final` is true when editing ends. */
	commit(key: string, text: string, final: boolean): void;
	/** Size may have changed; re-run layout. */
	requestLayout(): void;
	/** Editing finished (after the final commit). */
	editEnded?(card: NoteCard, how: EditEnd): void;
	/** Hovering / editing a note: highlight where it belongs in the text. */
	setActive?(key: string, on: boolean, reason: "hover" | "edit"): void;
}

/**
 * One sidenote / margin note. Shows rendered markdown; click to edit the raw
 * markdown in a small nested CodeMirror editor that writes back to the source.
 */
export class NoteCard {
	readonly el: HTMLElement;
	private numEl: HTMLElement;
	private bodyEl: HTMLElement;
	private editorEl: HTMLElement;
	private renderComp: Component | null = null;
	private renderSeq = 0;
	editor: EditorView | null = null;
	key: string;
	text = "";
	num = 0;
	kind: NoteEntry["kind"];
	/**
	 * Clipped notes (too tall, or crowded by the next note) show a fade; hovering
	 * expands them over their neighbours, clicking pins them open.
	 */
	clipped = false;
	expanded = false;
	pinned = false;
	private unpinListeners: (() => void) | null = null;

	constructor(private host: CardHost, note: NoteEntry, variant: "margin" | "inline" = "margin") {
		this.key = note.key;
		this.kind = note.kind;
		this.el = createDiv({ cls: ["tsn-note", "tsn-" + variant, "tsn-kind-" + note.kind] });
		if (variant === "margin") Object.assign(this.el.style, { position: "absolute", top: "0", left: "0" });
		this.el.dataset.tsnKey = note.key;
		this.numEl = this.el.createSpan({ cls: "tsn-note-num" });
		this.bodyEl = this.el.createDiv({ cls: "tsn-note-body markdown-rendered" });
		this.editorEl = this.el.createDiv({ cls: "tsn-note-editor" });

		// Keep the outer editor / workspace from reacting to clicks in the note.
		this.el.addEventListener("mousedown", (e) => e.stopPropagation());
		this.el.addEventListener("click", (e) => this.onClick(e));
		this.el.addEventListener("dblclick", (e) => this.onDblClick(e));
		this.el.addEventListener("contextmenu", (e) => showNoteMenu(e, this.host, this.key, () => this.startEdit()));
		this.el.addEventListener("mouseover", (e) => this.onHover(e));
		this.el.addEventListener("mouseenter", () => {
			this.host.setActive?.(this.key, true, "hover");
			if (this.clipped) this.setExpanded(true);
		});
		this.el.addEventListener("mouseleave", () => {
			this.host.setActive?.(this.key, false, "hover");
			this.setExpanded(false);
		});
		this.update(note, true);
	}

	update(note: NoteEntry, force = false) {
		this.key = note.key;
		this.el.dataset.tsnKey = note.key;
		if (note.num !== this.num || force) {
			this.num = note.num;
			this.numEl.setText(note.num ? String(note.num) : "");
			this.el.toggleClass("tsn-numbered", note.num > 0);
		}
		if (this.editor) {
			// Source changed underneath us (undo in the main editor, external edit...)
			if (note.text !== this.text && note.text !== this.editor.state.doc.toString()) {
				this.text = note.text;
				this.editor.dispatch({ changes: { from: 0, to: this.editor.state.doc.length, insert: note.text } });
			}
			return;
		}
		if (force || note.text !== this.text) {
			this.text = note.text;
			this.render();
		}
	}

	get editing() {
		return !!this.editor;
	}

	private render() {
		const seq = ++this.renderSeq;
		const comp = new Component();
		comp.load();
		const target = createDiv();
		const done = () => {
			if (seq !== this.renderSeq) {
				comp.unload();
				return;
			}
			this.renderComp?.unload();
			this.renderComp = comp;
			this.bodyEl.replaceChildren(...Array.from(target.childNodes));
			this.el.toggleClass("tsn-empty", !this.text.trim());
			this.host.requestLayout();
		};
		if (!this.text.trim()) return done();
		MarkdownRenderer.render(this.host.app, this.text, target, this.host.sourcePath(), comp).then(done, done);
	}

	private onClick(e: MouseEvent) {
		const a = (e.target as HTMLElement).closest("a");
		if (a && !this.editor) {
			if (a.hasClass("internal-link")) {
				e.preventDefault();
				const href = a.getAttr("data-href") ?? a.getAttr("href") ?? "";
				this.host.app.workspace.openLinkText(href, this.host.sourcePath(), Keymap.isModEvent(e));
			}
			return; // external links: default behaviour
		}
		if ((e.target as HTMLElement).closest("input, button, .tsn-note-editor")) return;
		if (this.editor) return;
		// A cut-off note opens in full first; the next click edits.
		if (this.clipped && !this.pinned) return this.pin();
		if (this.host.settings().editTrigger !== "click") return;
		// A drag that selected text is for copying, not editing.
		const sel = this.el.win.getSelection();
		if (sel && !sel.isCollapsed && this.el.contains(sel.anchorNode)) return;
		this.startEdit();
	}

	private onDblClick(e: MouseEvent) {
		if (this.editor || this.host.settings().editTrigger !== "dblclick") return;
		if ((e.target as HTMLElement).closest("a, input, button")) return;
		this.el.win.getSelection()?.removeAllRanges();
		this.startEdit();
	}

	private setExpanded(on: boolean) {
		if (on === this.expanded) return;
		this.expanded = on;
		this.el.toggleClass("tsn-expanded", on);
	}

	/** Keep a cut-off note open until a click elsewhere or Escape. */
	pin() {
		if (this.pinned || !this.clipped) return;
		this.pinned = true;
		this.el.addClass("tsn-pinned");
		const doc = this.el.doc;
		const down = (e: MouseEvent) => {
			if (!this.el.contains(e.target as Node)) this.unpin();
		};
		const key = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !this.editor) this.unpin();
		};
		doc.addEventListener("mousedown", down, true);
		doc.addEventListener("keydown", key, true);
		this.unpinListeners = () => {
			doc.removeEventListener("mousedown", down, true);
			doc.removeEventListener("keydown", key, true);
		};
	}

	unpin() {
		if (!this.pinned) return;
		this.pinned = false;
		this.el.removeClass("tsn-pinned");
		this.unpinListeners?.();
		this.unpinListeners = null;
	}

	/** Clicked its number in the text: highlight it, and open it if it's cut off. */
	reveal() {
		this.flash();
		this.pin();
	}

	/** Full height (as if not clipped) and the non-body part of it. Read phase. */
	measure(): { full: number; chrome: number } {
		const h = this.el.offsetHeight;
		if (this.editor) return { full: h, chrome: 0 };
		const chrome = h - this.bodyEl.offsetHeight;
		return { full: chrome + this.bodyEl.scrollHeight, chrome };
	}

	/** Position and clip decided by the layout. Write phase. */
	applyPlacement(p: { x: number; y: number; width: number; side: "left" | "right"; bodyMax: number | null }) {
		const st = this.el.style;
		const transform = `translate(${p.x}px, ${p.y}px)`;
		if (st.transform !== transform) st.transform = transform;
		if (st.width !== p.width + "px") st.width = p.width + "px";
		this.el.toggleClass("tsn-side-left", p.side === "left");
		this.el.toggleClass("tsn-side-right", p.side === "right");
		this.el.addClass("tsn-placed");
		const clipped = p.bodyMax !== null;
		const mh = clipped ? p.bodyMax + "px" : "";
		if (this.bodyEl.style.maxHeight !== mh) this.bodyEl.style.maxHeight = mh;
		if (clipped !== this.clipped) {
			this.clipped = clipped;
			this.el.toggleClass("tsn-clipped", clipped);
			if (!clipped) {
				this.unpin();
				this.setExpanded(false);
			}
		}
	}

	private onHover(e: MouseEvent) {
		const a = (e.target as HTMLElement).closest("a.internal-link");
		if (!a || this.editor) return;
		this.host.app.workspace.trigger("hover-link", {
			event: e,
			source: "preview",
			hoverParent: this,
			targetEl: a,
			linktext: a.getAttr("data-href") ?? a.getAttr("href"),
			sourcePath: this.host.sourcePath(),
		});
	}
	hoverPopover: unknown = null;

	startEdit(cursor: "end" | "start" = "end") {
		if (this.editor) {
			this.editor.focus();
			return;
		}
		this.el.addClass("tsn-editing");
		const finish = (how: EditEnd) => {
			this.stopEdit(how);
			return true;
		};
		const jump = (dir: 1 | -1) => {
			if (!this.host.editAdjacent) return false;
			const key = this.key;
			this.stopEdit("tab");
			this.host.editAdjacent(key, dir);
			return true;
		};
		this.editor = new EditorView({
			parent: this.editorEl,
			state: EditorState.create({
				doc: this.text,
				selection: { anchor: cursor === "end" ? this.text.length : 0 },
				extensions: [
					history(),
					EditorView.lineWrapping,
					...miniEditorExtensions(this.host.app, () => this.host.sourcePath()),
					placeholder(this.kind === "inline" ? "Margin note…" : "Sidenote…"),
					keymap.of([
						{ key: "Escape", run: () => finish("escape") },
						{ key: "Mod-Enter", run: () => finish("escape") },
						{ key: "Tab", run: () => jump(1) },
						{ key: "Shift-Tab", run: () => jump(-1) },
						...historyKeymap,
						...defaultKeymap,
					]),
					EditorView.updateListener.of((u) => {
						if (!u.docChanged) return;
						this.text = u.state.doc.toString();
						this.host.commit(this.key, this.text, false);
						this.host.requestLayout();
					}),
					EditorView.domEventHandlers({
						blur: (_e, view) => {
							// Focus may move inside the note (e.g. to a scrollbar); check after it settles.
							window.setTimeout(() => {
								if (this.editor === view && !view.hasFocus) this.stopEdit("blur");
							}, 0);
							return false;
						},
						paste: (e, view) => this.insertFiles(view, e, e.clipboardData, "paste"),
						drop: (e, view) => this.insertFiles(view, e, e.dataTransfer, "drop"),
						keydown: (e) => {
							// Don't let app-level hotkeys (undo, bold...) hit the main editor.
							e.stopPropagation();
							return false;
						},
					}),
				],
			}),
		});
		this.editor.focus();
		this.host.setActive?.(this.key, true, "edit");
		this.host.requestLayout();
	}

	/**
	 * Paste / drop of files (clipboard images, files from the OS, files dragged
	 * from the file explorer): save as attachments like Obsidian's editor does and
	 * insert links in the user's link format.
	 */
	private insertFiles(view: EditorView, e: Event, data: DataTransfer | null, how: "paste" | "drop"): boolean {
		const app = this.host.app;
		const sourcePath = this.host.sourcePath();
		const files = data ? Array.from(data.files) : [];
		// Dragged from the file explorer: link to the existing file.
		const dragged = how === "drop" && !files.length ? (app as unknown as { dragManager?: { draggable?: { type?: string; file?: TFile; files?: TFile[] } } }).dragManager?.draggable : null;
		const vaultFiles = dragged ? (dragged.files ?? (dragged.file ? [dragged.file] : [])) : [];
		if (!files.length && !vaultFiles.length) return false;
		e.preventDefault();
		const pos =
			how === "drop" && e instanceof MouseEvent
				? view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head
				: view.state.selection.main.head;
		const embed = (f: TFile) =>
			(/^(png|jpe?g|gif|bmp|svg|webp|avif|mp3|wav|m4a|ogg|mp4|webm|mov|pdf)$/i.test(f.extension) ? "!" : "") +
			app.fileManager.generateMarkdownLink(f, sourcePath);
		const insert = (text: string) => {
			if (this.editor !== view) return; // editing ended meanwhile
			const at = Math.min(pos, view.state.doc.length);
			view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
		};
		if (vaultFiles.length) {
			insert(vaultFiles.map(embed).join("\n"));
			return true;
		}
		(async () => {
			const links: string[] = [];
			for (const file of files) {
				const ext = file.name.includes(".") ? file.name.split(".").pop()! : (file.type.split("/")[1] ?? "bin").replace("jpeg", "jpg").replace("svg+xml", "svg");
				const name =
					how === "paste" && file.type.startsWith("image/")
						? `Pasted image ${moment().format("YYYYMMDDHHmmss")}.${ext}`
						: file.name || `Attachment ${moment().format("YYYYMMDDHHmmss")}.${ext}`;
				const path = await app.fileManager.getAvailablePathForAttachment(name, sourcePath);
				const created = await app.vault.createBinary(path, await file.arrayBuffer());
				links.push(embed(created));
			}
			insert(links.join("\n"));
		})().catch((err) => console.error("Tufte sidenotes: could not save attachment", err));
		return true;
	}

	stopEdit(how: EditEnd = "blur") {
		if (!this.editor) return;
		const text = this.editor.state.doc.toString();
		this.editor.destroy();
		this.editor = null;
		this.editorEl.empty();
		this.el.removeClass("tsn-editing");
		this.unpin();
		this.host.setActive?.(this.key, false, "edit");
		this.text = text;
		this.host.commit(this.key, text, true);
		this.render();
		this.host.editEnded?.(this, how);
	}

	flash() {
		this.el.removeClass("tsn-flash");
		void this.el.offsetWidth;
		this.el.addClass("tsn-flash");
	}

	destroy() {
		this.unpin();
		this.renderSeq++;
		if (this.editor) {
			this.editor.destroy();
			this.editor = null;
		}
		this.renderComp?.unload();
		this.renderComp = null;
		this.el.remove();
	}
}
