import { App, Component, Editor, MarkdownRenderer, MarkdownView, Plugin, PluginSettingTab, Setting } from "obsidian";
import type { EditorView } from "@codemirror/view";
import { DEFAULT_SETTINGS, SidenoteSettings } from "./settings";
import { flashNote, livePreviewExtension, refresh, requestEdit } from "./livepreview";
import { tidyFootnotes } from "./ops";
import { EditorView as CMView } from "@codemirror/view";
import { parseSidenotes } from "./parser";
import { ReadingSupport } from "./reading";
import { PrintSupport } from "./print";

export default class TufteSidenotesPlugin extends Plugin {
	settings: SidenoteSettings = { ...DEFAULT_SETTINGS };
	reading!: ReadingSupport;
	/** Console debugging: render markdown like Obsidian does (e.g. to simulate PDF export). */
	debug = {
		render: async (md: string, el: HTMLElement, path: string) => {
			const c = new Component();
			c.load();
			await MarkdownRenderer.render(this.app, md, el, path, c);
			return c;
		},
	};

	async onload() {
		await this.loadSettings();
		this.reading = new ReadingSupport(this);

		this.registerEditorExtension(livePreviewExtension(this));
		this.registerMarkdownPostProcessor(this.reading.postProcess, 100);

		const attach = () => {
			this.app.workspace.iterateAllLeaves((leaf) => {
				if (leaf.view instanceof MarkdownView) this.reading.attach(leaf.view);
			});
			this.reading.sweep();
		};
		this.app.workspace.onLayoutReady(attach);
		this.registerEvent(this.app.workspace.on("layout-change", attach));
		this.registerEvent(this.app.workspace.on("file-open", attach));
		this.registerEvent(this.app.vault.on("modify", (f) => this.reading.refreshAll(f as never)));
		// Theme / snippet changes move the column around.
		this.registerEvent(this.app.workspace.on("css-change", () => this.relayout()));
		this.register(() => this.reading.destroy());

		// PDF export renders into body > .print, in whichever window exports.
		const print = new PrintSupport(() => this.settings);
		print.watch(document);
		this.app.workspace.onLayoutReady(() =>
			this.app.workspace.iterateAllLeaves((leaf) => print.watch(leaf.view.containerEl.doc)),
		);
		this.registerEvent(this.app.workspace.on("window-open", (_w, win) => print.watch(win.document)));
		this.register(() => print.destroy());

		this.addCommand({
			id: "insert-sidenote",
			name: "Insert sidenote (numbered footnote)",
			editorCallback: (editor) => this.insertSidenote(editor),
		});
		this.addCommand({
			id: "insert-margin-note",
			name: "Insert margin note (inline, unnumbered)",
			editorCallback: (editor) => this.insertMarginNote(editor),
		});
		this.addCommand({
			id: "edit-sidenote-at-cursor",
			name: "Edit sidenote at cursor in the margin",
			editorCheckCallback: (checking, editor) => {
				const cm = cmOf(editor);
				if (!cm) return false;
				const pos = cm.state.selection.main.head;
				const mark = parseSidenotes(cm.state.doc.toString()).marks.find((m) => m.from <= pos && m.to >= pos);
				if (!mark) return false;
				if (!checking) cm.dispatch({ effects: requestEdit.of({ key: mark.key }) });
				return true;
			},
		});

		this.addCommand({
			id: "next-sidenote",
			name: "Go to next sidenote",
			editorCallback: (editor) => this.gotoSidenote(editor, 1),
		});
		this.addCommand({
			id: "previous-sidenote",
			name: "Go to previous sidenote",
			editorCallback: (editor) => this.gotoSidenote(editor, -1),
		});
		this.addCommand({
			id: "tidy-footnotes",
			name: "Tidy footnotes (renumber in reading order, sort definitions)",
			editorCallback: (editor) => {
				const cm = cmOf(editor);
				if (!cm) return;
				const changes = tidyFootnotes(cm.state.doc.toString());
				if (changes.length) cm.dispatch({ changes, userEvent: "input.tsn" });
			},
		});

		this.addSettingTab(new SidenoteSettingTab(this.app, this));
		document.body.addClass("tsn-enabled");
		this.register(() => document.body.removeClass("tsn-enabled"));
	}

	private insertSidenote(editor: Editor) {
		const cm = cmOf(editor);
		if (!cm) return;
		const state = cm.state;
		const idx = parseSidenotes(state.doc.toString());
		let n = 1;
		for (const id of idx.defIds) if (/^\d+$/.test(id)) n = Math.max(n, parseInt(id) + 1);
		const ref = `[^${n}]`;
		const pos = state.selection.main.head;
		const doc = state.doc;
		const text = doc.toString();
		// Definitions go at the end; separated from prose by a blank line.
		let k = doc.lines;
		while (k > 1 && !doc.line(k).text.trim()) k--;
		const afterDefs = /^ {0,3}\[\^[^\]\s]+\]:|^( {4}|\t)/.test(doc.line(k).text);
		const need = afterDefs ? 1 : 2;
		const have = text.length - text.replace(/\n+$/, "").length;
		const tail = "\n".repeat(Math.max(0, need - have)) + `${ref}: `;
		cm.dispatch({
			changes: [
				{ from: pos, insert: ref },
				{ from: doc.length, insert: tail },
			],
			selection: { anchor: pos + ref.length },
			effects: requestEdit.of({ key: "fn:" + n }),
			userEvent: "input.tsn",
		});
	}

	/** Move the cursor to just after the next / previous note mark, and highlight its note. */
	private gotoSidenote(editor: Editor, dir: 1 | -1) {
		const cm = cmOf(editor);
		if (!cm) return;
		const head = cm.state.selection.main.head;
		const marks = parseSidenotes(cm.state.doc.toString()).marks;
		const m = dir > 0 ? marks.find((x) => x.from > head || (x.from === head && x.to > head)) : [...marks].reverse().find((x) => x.to < head);
		if (!m) return;
		cm.dispatch({
			selection: { anchor: m.to },
			effects: [CMView.scrollIntoView(m.to, { y: "nearest", yMargin: 120 }), flashNote.of(m.key)],
		});
	}

	private insertMarginNote(editor: Editor) {
		const cm = cmOf(editor);
		if (!cm) return;
		const pos = cm.state.selection.main.head;
		cm.dispatch({
			changes: { from: pos, insert: "^[]" },
			selection: { anchor: pos + 3 },
			effects: requestEdit.of({ anchor: pos }),
			userEvent: "input.tsn",
		});
	}

	/** Re-measure everything without re-rendering. */
	relayout() {
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof MarkdownView) cmOf(leaf.view.editor)?.dispatch({ effects: refresh.of(null) });
		});
		this.reading.refreshAll();
	}

	refreshViews() {
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (!(leaf.view instanceof MarkdownView)) return;
			cmOf(leaf.view.editor)?.dispatch({ effects: refresh.of(null) });
			if (leaf.view.getMode() === "preview") leaf.view.previewMode.rerender(true);
		});
		this.reading.refreshAll();
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
		this.refreshViews();
	}
}

function cmOf(editor: Editor): EditorView | null {
	return ((editor as unknown as { cm?: EditorView }).cm as EditorView) ?? null;
}

class SidenoteSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: TufteSidenotesPlugin) {
		super(app, plugin);
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		const s = this.plugin.settings;
		const save = () => this.plugin.saveSettings();

		new Setting(containerEl)
			.setName("Live Preview")
			.setDesc("Show sidenotes in the margin while editing.")
			.addToggle((t) => t.setValue(s.livePreview).onChange((v) => ((s.livePreview = v), save())));
		new Setting(containerEl)
			.setName("Reading view")
			.setDesc("Show sidenotes in the margin in Reading view.")
			.addToggle((t) => t.setValue(s.readingView).onChange((v) => ((s.readingView = v), save())));
		new Setting(containerEl)
			.setName("Hide footnote definitions in Live Preview")
			.setDesc("The [^id]: lines disappear (they live in the margin). Move the cursor onto them to reveal.")
			.addToggle((t) => t.setValue(s.hideDefinitions).onChange((v) => ((s.hideDefinitions = v), save())));

		new Setting(containerEl)
			.setName("Highlight on hover")
			.setDesc("While hovering or editing a note, highlight its number and the phrase it belongs to (or just the number).")
			.addDropdown((d) =>
				d
					.addOptions({ sentence: "Number and phrase", number: "Number only", off: "Off" })
					.setValue(s.hoverHighlight)
					.onChange((v) => ((s.hoverHighlight = v as SidenoteSettings["hoverHighlight"]), save())),
			);

		new Setting(containerEl)
			.setName("Edit notes with")
			.setDesc("Single click (dragging still selects text for copying) or double click.")
			.addDropdown((d) =>
				d
					.addOptions({ click: "Single click", dblclick: "Double click" })
					.setValue(s.editTrigger)
					.onChange((v) => ((s.editTrigger = v as SidenoteSettings["editTrigger"]), save())),
			);

		new Setting(containerEl)
			.setName("Crowded notes")
			.setDesc("When a note runs into the next one: cut it off with a fade so every note stays level with its line (hover or click to see it all), or push the next note down.")
			.addDropdown((d) =>
				d
					.addOptions({ clip: "Cut off (stay level)", stack: "Push down" })
					.setValue(s.crowded)
					.onChange((v) => ((s.crowded = v as SidenoteSettings["crowded"]), save())),
			);
		new Setting(containerEl)
			.setName("Unnumbered notes in the opposite margin")
			.setDesc("Put ^[margin notes] and ```marginnote blocks in the left margin (numbered sidenotes stay right), when there's room.")
			.addToggle((t) => t.setValue(s.marginNotesLeft).onChange((v) => ((s.marginNotesLeft = v), save())));

		const num = (name: string, desc: string, key: keyof SidenoteSettings) =>
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addText((t) =>
					t.setValue(String(s[key])).onChange((v) => {
						const n = parseInt(v);
						if (!isNaN(n) && n >= 0) ((s as unknown as Record<string, number>)[key] = n), save();
					}),
				);
		num("Sidenote width", "Preferred width of the sidenote column (px).", "noteWidth");
		num("Left margin width", "Preferred width of the column for unnumbered notes (px).", "leftNoteWidth");
		num("Minimum sidenote width", "Narrower than this, notes collapse to tap-to-expand (px).", "minNoteWidth");
		num("Minimum text width", "Never shrink the text column below this to make room (px).", "minTextWidth");
		num("Gap", "Space between text and margin notes (px).", "gap");
		num("Note spacing", "Vertical space between stacked notes (px).", "spacing");
		num("Maximum note height", "Taller notes are cut off with a fade; hover or click to see them in full (px, 0 = off).", "maxNoteHeight");

		containerEl.createEl("p", {
			cls: "setting-item-description",
			text: "Put notes in the left margin of a note with cssclasses: sidenotes-left. Fonts and colours can be changed with the Style Settings plugin.",
		});
	}
}
