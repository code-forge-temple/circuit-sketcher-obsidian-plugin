/************************************************************************
 *    Copyright (C) 2024 Code Forge Temple                              *
 *    This file is part of circuit-sketcher-obsidian-plugin project.    *
 *    Licensed under the GNU General Public License v3.0.               *
 *    See the LICENSE file in the project root for more information.    *
 ************************************************************************/

import {Notice, TFile, addIcon} from "obsidian";
import {CanvasManager} from "circuit-sketcher-core";
import {CIRCUIT_VIEW_TYPE, CircuitSketcherView} from "./CircuitSketcherView";
import {CircuitSketcherSettingTab} from './CircuitSketcherSettingTab';
import icon from './assets/icon.svg';
import {createIntermediaryFolders, dataUrlToUint8Array, hashPath, reportFailure} from "./utils/utils";
import {CREATE_FILE_COMMAND, FILE_EXTENSION, NEW_LIBRARY_CONTENT} from "./constants/constants";
import UpgradablePlugin from "./UpgradablePlugin";
import {CircuitSketcherEmbed, EmbedImageSource} from "./CircuitSketcherEmbed";
import {circuitDrop} from "./circuitDrop";


export default class CircuitSketcherPlugin extends UpgradablePlugin implements EmbedImageSource {
    // circuits embedded right now (canvas cards, Live Preview, hover previews), refreshed with each new picture
    private readonly embeds = new Set<CircuitSketcherEmbed>();

    async onload () {
        await super.onload();

        this.addSettingTab(new CircuitSketcherSettingTab(this.app, this));

        addIcon('circuit', icon);

        // Register the custom view for `.circuit-sketcher` files
        this.registerView(CIRCUIT_VIEW_TYPE, (leaf) => new CircuitSketcherView(leaf, this));

        // Register `.circuit-sketcher` files to be visible in the file explorer
        this.registerExtensions([FILE_EXTENSION], CIRCUIT_VIEW_TYPE);

        /* a `.circuit-sketcher` file embedded anywhere Obsidian embeds files shows its picture: canvas
         * cards, Live Preview and hover previews (reading view has the post processor below). Through
         * an API Obsidian doesn't publish - without it, those keep showing the file's name. */
        const embedRegistry = this.app.embedRegistry;

        if (typeof embedRegistry?.registerExtension === "function") {
            embedRegistry.registerExtension(FILE_EXTENSION, (context, file) => new CircuitSketcherEmbed(context, file, this));
            this.register(() => embedRegistry.unregisterExtension(FILE_EXTENSION));
        }

        this.registerEditorExtension(circuitDrop(this.app));

        // Add a command to create a new `.circuit-sketcher` file
        this.addCommand({
            id: "circuit-sketcher-create-new",
            name: "Create new file",
            callback: this.createNewCircuitSketcher,
        });

        // Add a button to create a new `.circuit-sketcher` file
        this.addRibbonIcon('circuit', CREATE_FILE_COMMAND, () => this.createNewCircuitSketcher());

        // Add a context menu item to create a new `.circuit-sketcher` file in Obsidian file explorer
        this.registerEvent(
            this.app.workspace.on('file-menu', (menu, file) => {
                menu.addItem((item) => {
                    const targetPath = file instanceof TFile
                        ? this.app.vault.getAbstractFileByPath(file.parent?.path || "")?.path
                        : file.path;

                    item
                        .setTitle(CREATE_FILE_COMMAND)
                        .setIcon("circuit")
                        .onClick(() => this.createNewCircuitSketcher(targetPath));
                });
            })
        );

        /* the other way to put a circuit in a note: as a link, without its picture. The menu of a link in a
         * note already has a "Copy link" of Obsidian's. */
        this.registerEvent(
            this.app.workspace.on('file-menu', (menu, file, source) => {
                if (!(file instanceof TFile) || file.extension !== FILE_EXTENSION || source === 'link-context-menu') return;

                menu.addItem((item) => {
                    item
                        .setTitle("Copy link")
                        .setIcon("lucide-link")
                        .setSection("info")
                        .onClick(() => {
                            navigator.clipboard.writeText(this.app.fileManager.generateMarkdownLink(file, ""))
                                .then(() => new Notice("Copied to your clipboard"))
                                .catch(reportFailure("copy the circuit's link"));
                        });
                });
            })
        );

        // substitute the internal embeded `.circuit-sketcher` file with an image of it
        this.registerMarkdownPostProcessor(async (el, ctx) => {
            const embeds = el.querySelectorAll(`span.internal-embed[src$=".${FILE_EXTENSION}"]`);

            for (const embed of embeds) {
                let fileName = embed.getAttribute('src');

                if (!fileName) continue;

                const file = this.app.metadataCache.getFirstLinkpathDest(fileName, ctx.sourcePath);

                if (!file) continue;

                fileName = file.path;

                const link = createEl('a', {
                    cls: 'internal-link',
                    href: this.app.metadataCache.fileToLinktext(file, ctx.sourcePath, true),
                    attr: {'data-href': fileName},
                });
                const img = link.createEl('img');

                // no broken-image icon
                this.showCacheImage(img, fileName, () => img.hide());

                embed.parentElement?.replaceChild(link, embed);
            }
        });
    }

    public fileName: string = "";

    // an arrow, so it can be handed to Obsidian as the command's callback and keep its `this`
    private createNewCircuitSketcher = async (path: string = ""): Promise<void> => {
        const newFileName = await this.generateUniqueFileName("Untitled", FILE_EXTENSION, path);
        const file = await this.app.vault.create(path ? `${path}/${newFileName}`: newFileName, "");
        const leaf = this.app.workspace.getLeaf(false);

        this.fileName = newFileName.split('.')[0];

        await leaf.openFile(file);
    };

    private async generateUniqueFileName (baseName: string, extension: string, path: string=""): Promise<string> {
        let index = 0;
        let fileName = `${baseName}.${extension}`;

        while (await this.app.vault.adapter.exists(path ? `${path}/${fileName}` : fileName)) {
            index += 1;
            fileName = `${baseName} ${index}.${extension}`;
        }

        return fileName;
    }

    public async getLibraryFile (): Promise<string> {
        await createIntermediaryFolders(this.app.vault, this.settings.libraryPath);

        if (!(await this.app.vault.adapter.exists(this.settings.libraryPath))) {
            try {
                await this.app.vault.adapter.write(this.settings.libraryPath, NEW_LIBRARY_CONTENT);
            } catch { /*ignore*/}
        }

        return (await this.app.vault.adapter.read(this.settings.libraryPath)) || NEW_LIBRARY_CONTENT;;
    }

    public async setLibraryFile (content: string): Promise<void> {
        await createIntermediaryFolders(this.app.vault, this.settings.libraryPath);
        await this.app.vault.adapter.write(this.settings.libraryPath, content);
    }

    public async setCacheImageFile (fileName: string | undefined, getFileContentAsDataUrl: () => Promise<string>): Promise<void> {
        if (!fileName) return;

        const fileContent = dataUrlToUint8Array(await getFileContentAsDataUrl());
        const cachePath = this.cacheImagePath(fileName);
        const oldCachePath = this.oldCacheImagePath(fileName);

        await createIntermediaryFolders(this.app.vault, cachePath);
        await this.app.vault.adapter.writeBinary(cachePath, fileContent);

        this.embeds.forEach((embed) => {
            if (embed.file.path === fileName) embed.refresh();
        });

        if (await this.app.vault.adapter.exists(oldCachePath)) {
            await this.app.vault.adapter.remove(oldCachePath);
        }
    }

    private cacheImagePath (filePath: string): string {
        return `${this.oldCacheImagePath(filePath)}@${CanvasManager.PNG_DENSITY}x`;
    }

    // up to 1.5.6, pictures had one pixel for each canvas unit
    private oldCacheImagePath (filePath: string): string {
        return `${this.settings.cachePath}/${hashPath(filePath)}`;
    }

    public showCacheImage (img: HTMLImageElement, filePath: string, onMissing: () => void): void {
        const url = (path: string) => this.app.vault.adapter.getResourcePath(path);

        img.onerror = () => {
            img.onerror = onMissing;
            img.removeAttribute("srcset");
            img.src = url(this.oldCacheImagePath(filePath));
        };

        // next to a srcset, a src counts as its 1x image, and a 1x screen would pick it
        img.removeAttribute("src");
        img.srcset = `${url(this.cacheImagePath(filePath))} ${CanvasManager.PNG_DENSITY}x`;
    }

    public watchEmbed (embed: CircuitSketcherEmbed): void {
        this.embeds.add(embed);
    }

    public unwatchEmbed (embed: CircuitSketcherEmbed): void {
        this.embeds.delete(embed);
    }
}
