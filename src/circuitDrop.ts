/************************************************************************
 *    Copyright (C) 2027 Code Forge Temple                              *
 *    This file is part of circuit-sketcher-obsidian-plugin project.    *
 *    Licensed under the GNU General Public License v3.0.               *
 *    See the LICENSE file in the project root for more information.    *
 ************************************************************************/

import {Extension, Prec} from "@codemirror/state";
import {EditorView} from "@codemirror/view";
import {App, Platform, TFile, editorInfoField} from "obsidian";
import {FILE_EXTENSION} from "./constants/constants";

// how Obsidian describes the files it drags, one per line: obsidian://open?vault=Electronics&file=LED%20blinker.circuit-sketcher
const OPEN_URL = "obsidian://open?";

const circuitOf = (app: App, url: string): TFile | null => {
    if (!url.startsWith(OPEN_URL)) return null;

    const query = new URLSearchParams(url.slice(OPEN_URL.length));

    if (query.get("vault") !== app.vault.getName()) return null;

    const file = app.vault.getAbstractFileByPath(query.get("file") ?? "");

    return file instanceof TFile && file.extension === FILE_EXTENSION ? file : null;
};

/* A circuit dropped into a note shows its picture, as a dropped image does: Obsidian writes `![[...]]`
 * only for the file types it knows, and a plain `[[...]]` link for the others. Circuits dropped together
 * with other files are left to Obsidian, and so stay plain links.
 */
export const circuitDrop = (app: App): Extension => Prec.highest(EditorView.domEventHandlers({
    drop: (event, view) => {
        // with this key, Obsidian opens the dropped file instead
        if (Platform.isMacOS ? event.shiftKey : event.altKey) return false;

        // a piece of a note being moved has text too, but is no list of urls
        if (!event.dataTransfer?.types.includes("text/uri-list")) return false;

        // the text, because text/uri-list keeps only one url on its way through the system
        const urls = event.dataTransfer.getData("text/plain").split(/\r?\n/);
        const circuits = urls.map((url) => circuitOf(app, url)).filter((circuit) => circuit !== null);

        if (circuits.length < urls.length) return false;

        const note = view.state.field(editorInfoField, false)?.file ?? app.workspace.getActiveFile();
        const insert = circuits.map((circuit) => `!${app.fileManager.generateMarkdownLink(circuit, note?.path ?? "")}`).join("\n");
        const from = view.posAtCoords({x: event.clientX, y: event.clientY}, false);

        view.dispatch({changes: {from, insert}, selection: {anchor: from + insert.length}, userEvent: "input.drop"});
        view.focus();

        return true;
    },
}));
