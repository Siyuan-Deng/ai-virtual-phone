// lib/mixology/folders.ts
// 独家特调 · 文件夹：酒柜材料（角色卡除外）、我的配方、对局共用一套，只用来分组。
// 共用是因为一次导入的东西会散在好几格里：建一个「某某」，每一格都能按它收。
// 谁在哪个文件夹单独记一张表（条目 id → 文件夹 id），不写进条目本身——
// 导出、上架、重新导入都不用管它，挪动也不会被当成「改过」。

import { kvGet, kvSet, registerKvMigration } from "../kv-db";
import { createItemFolder, loadItemFolders, saveItemFolders, type ItemFolder } from "../item-folders";

const FOLDERS_KEY = "mixology_folders_v1";
const PLACES_KEY = "mixology_folder_places_v1";

registerKvMigration(FOLDERS_KEY);
registerKvMigration(PLACES_KEY);

export type MixFolder = ItemFolder;
/** 条目 id → 文件夹 id */
export type MixFolderPlaces = Record<string, string>;
/** 选文件夹那一栏的结果：放进现成的 / 不放（null），或者用这个名字新建 */
export type MixFolderChoice = { folderId: string | null } | { newName: string };

export function loadMixFolders(): MixFolder[] {
    return loadItemFolders(FOLDERS_KEY);
}

export function loadMixFolderPlaces(): MixFolderPlaces {
    try {
        const parsed = JSON.parse(kvGet(PLACES_KEY) || "{}") as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    } catch {
        return {};
    }
}

function savePlaces(places: MixFolderPlaces): void {
    kvSet(PLACES_KEY, JSON.stringify(places));
}

/** 放进文件夹；folderId 为 null 就是移出来 */
export function moveToMixFolder(ids: string[], folderId: string | null): void {
    if (!ids.length) return;
    const places = loadMixFolderPlaces();
    for (const id of ids) {
        if (folderId) places[id] = folderId;
        else delete places[id];
    }
    savePlaces(places);
}

/** 条目删掉以后把它的位置也清掉 */
export function forgetMixFolderItem(id: string): void {
    const places = loadMixFolderPlaces();
    if (!(id in places)) return;
    delete places[id];
    savePlaces(places);
}

/** 选好的那一项落成文件夹 id。新建时已经有同名的就用那个，名字留空等于不放 */
export function settleMixFolderChoice(choice: MixFolderChoice): string | null {
    if ("folderId" in choice) return choice.folderId;
    const name = choice.newName.trim();
    if (!name) return null;
    const folders = loadMixFolders();
    const same = folders.find((folder) => folder.name === name);
    if (same) return same.id;
    const folder = createItemFolder("mixfold", name);
    saveItemFolders(FOLDERS_KEY, [...folders, folder]);
    return folder.id;
}

export function patchMixFolder(id: string, patch: Partial<Pick<MixFolder, "name" | "pinned">>): void {
    saveItemFolders(FOLDERS_KEY, loadMixFolders().map((folder) => (folder.id === id ? { ...folder, ...patch } : folder)));
}

/** 只删文件夹，里面的东西回到最外层 */
export function deleteMixFolder(id: string): void {
    saveItemFolders(FOLDERS_KEY, loadMixFolders().filter((folder) => folder.id !== id));
    savePlaces(Object.fromEntries(Object.entries(loadMixFolderPlaces()).filter(([, folderId]) => folderId !== id)));
}

export type MixFolderGroup<T> = { folder: MixFolder; items: T[] };

/**
 * 按文件夹分一份列表。openId 为 null 是最外层：有东西的文件夹（置顶的在前）加没分的；
 * 点进某个文件夹时只剩它里面的。
 */
export function groupByMixFolder<T extends { id: string }>(
    items: T[],
    folders: MixFolder[],
    places: MixFolderPlaces,
    openId: string | null,
): { groups: MixFolderGroup<T>[]; items: T[] } {
    if (openId) return { groups: [], items: items.filter((item) => places[item.id] === openId) };
    const known = new Set(folders.map((folder) => folder.id));
    return {
        groups: [...folders.filter((f) => f.pinned), ...folders.filter((f) => !f.pinned)]
            .map((folder) => ({ folder, items: items.filter((item) => places[item.id] === folder.id) }))
            .filter((group) => group.items.length > 0),
        items: items.filter((item) => !known.has(places[item.id] ?? "")),
    };
}

/** 导入时新文件夹的默认名：文件名去掉后缀、下载时加的 (1)、和「（独家特调材料）」这类说明 */
export function mixFolderNameFromFile(fileName: string): string {
    return fileName
        .replace(/\.(json|png)$/i, "")
        .replace(/\s*\(\d+\)$/, "")
        .replace(/\.配方$/, "")
        .replace(/[（(]独家特调[^）)]*[）)]$/, "")
        .trim()
        .slice(0, 40);
}

/** 选文件夹那一栏的初值：正看着的文件夹优先，其次同名的，再不然用这个名字新建 */
export function defaultMixFolderChoice(name: string, folders: MixFolder[], currentId: string | null): MixFolderChoice {
    if (currentId) return { folderId: currentId };
    const same = folders.find((folder) => folder.name === name);
    return same ? { folderId: same.id } : { newName: name };
}
