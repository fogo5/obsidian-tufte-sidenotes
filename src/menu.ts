import { Menu, Notice } from "obsidian";
import { convertNote, deleteNote, kindOf, NoteKindTarget } from "./ops";
import type { CardHost } from "./card";

const TARGETS: [NoteKindTarget, string, string][] = [
	["footnote", "Convert to numbered sidenote", "hash"],
	["inline", "Convert to margin note", "align-left"],
	["block", "Convert to block note", "square"],
	["blockNumbered", "Convert to numbered block note", "list-ordered"],
];

/** Right-click menu for a note (on the margin note or on its number in the text). */
export function showNoteMenu(evt: MouseEvent, host: CardHost, key: string, edit?: () => void) {
	const note = host.noteFor(key);
	if (!note) return;
	evt.preventDefault();
	evt.stopPropagation();
	const menu = new Menu();
	if (edit) menu.addItem((i) => i.setTitle("Edit note").setIcon("pencil").onClick(edit));
	menu.addItem((i) => i.setTitle("Jump to source").setIcon("file-code-2").onClick(() => host.reveal(key)));
	menu.addItem((i) =>
		i
			.setTitle("Copy note text")
			.setIcon("copy")
			.onClick(() => {
				void navigator.clipboard.writeText(note.text);
				new Notice("Note copied");
			}),
	);
	menu.addSeparator();
	const current = kindOf(note);
	for (const [target, title, icon] of TARGETS) {
		if (target === current) continue;
		menu.addItem((i) =>
			i
				.setTitle(title)
				.setIcon(icon)
				.onClick(() => host.run((text, idx) => convertNote(text, idx, key, target))),
		);
	}
	menu.addSeparator();
	menu.addItem((i) =>
		i
			.setTitle("Delete note")
			.setIcon("trash-2")
			.setWarning(true)
			.onClick(() => host.run((text, idx) => deleteNote(text, idx, key))),
	);
	// Explicit document: the note may live in a popout window.
	menu.showAtPosition({ x: evt.clientX, y: evt.clientY }, (evt.target as Node).ownerDocument ?? undefined);
}
