// lib/mixology/folders.ts
// 独家特调 · 文件夹：只用来分组。酒柜每一格（角色卡除外）、我的配方、对局各有各的一套，
// 互相看不见；同一格里不重名，所以挪动和导入都按名字认文件夹。
// 一次导入的东西会散在好几格里：选「某某」就是每一格各放进自己的「某某」，没有就建一个。
// 谁在哪个文件夹单独记一张表（条目 id → 文件夹 id），不写进条目本身——
// 导出、上架、重新导入都不用管它，挪动也不会被当成「改过」。

import { kvGet, kvSet, registerKvMigration } from "../kv-db";
import { createItemFolder, loadItemFolders, saveItemFolders, type ItemFolder } from "../item-folders";
import type { MixMaterialKind } from "./types";

const FOLDERS_KEY = "mixology_folders_v1";
const PLACES_KEY = "mixology_folder_places_v1";

registerKvMigration(FOLDERS_KEY);
registerKvMigration(PLACES_KEY);

/** 文件夹归哪一处：酒柜的某一格、我的配方，或者对局 */
export type MixFolderScope = MixMaterialKind | "recipe" | "game";
export type MixFolder = ItemFolder & { scope: MixFolderScope };
/** 要归类的一件东西 */
export type MixFolderItem = { id: string; scope: MixFolderScope };
/** 条目 id → 文件夹 id */
export type MixFolderPlaces = Record<string, string>;
/** 选文件夹那一栏的结果：放进现成的 / 不放（null），或者用这个名字新建 */
export type MixFolderChoice = { name: string | null } | { newName: string };

/** 存着的原样；刚上线那一版各处共用一套，没有 scope */
function loadStoredFolders(): (ItemFolder & { scope?: MixFolderScope })[] {
    const scopes = new Map<string, MixFolderScope>();
    try {
        const parsed = JSON.parse(kvGet(FOLDERS_KEY) || "[]") as unknown;
        if (Array.isArray(parsed)) {
            for (const item of parsed as { id?: unknown; scope?: unknown }[]) {
                if (typeof item?.scope === "string") scopes.set(String(item.id), item.scope as MixFolderScope);
            }
        }
    } catch { /* 读不出来时 loadItemFolders 也是空的 */ }
    return loadItemFolders(FOLDERS_KEY).map((folder) => ({ ...folder, scope: scopes.get(folder.id) }));
}

/** 不给 scope 是全部 */
export function loadMixFolders(scope?: MixFolderScope): MixFolder[] {
    return loadStoredFolders().filter((folder): folder is MixFolder => Boolean(folder.scope) && (!scope || folder.scope === scope));
}

/**
 * 把共用的那一版拆开：里面有哪几格的东西，就在哪几格各留一个同名的。
 * 空的不知道归谁，直接去掉。拆过就没有不带 scope 的了，再调不会动。
 */
export function splitSharedMixFolders(items: MixFolderItem[]): void {
    const stored = loadStoredFolders();
    if (stored.every((folder) => folder.scope)) return;
    const places = loadMixFolderPlaces();
    const next = stored.filter((folder): folder is MixFolder => Boolean(folder.scope));
    for (const shared of stored) {
        if (shared.scope) continue;
        for (const { id, scope } of items) {
            if (places[id] !== shared.id) continue;
            let own = next.find((folder) => folder.scope === scope && folder.name === shared.name);
            if (!own) {
                own = { ...shared, id: createItemFolder("mixfold", shared.name).id, scope };
                next.push(own);
            }
            places[id] = own.id;
        }
    }
    const known = new Set(next.map((folder) => folder.id));
    saveItemFolders(FOLDERS_KEY, next);
    savePlaces(Object.fromEntries(Object.entries(places).filter(([, folderId]) => known.has(folderId))));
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

/** 这一处叫这个名字的文件夹，没有就建一个 */
export function ensureMixFolder(name: string, scope: MixFolderScope): MixFolder {
    const same = loadMixFolders(scope).find((folder) => folder.name === name);
    if (same) return same;
    const folder: MixFolder = { ...createItemFolder("mixfold", name), scope };
    saveItemFolders(FOLDERS_KEY, [...loadMixFolders(), folder]);
    return folder;
}

/** 按名字归类：每件放进自己那一处叫这个名字的文件夹；null 就是移出来 */
export function fileMixItems(items: MixFolderItem[], name: string | null): void {
    for (const scope of new Set(items.map((item) => item.scope))) {
        moveToMixFolder(
            items.filter((item) => item.scope === scope).map((item) => item.id),
            name ? ensureMixFolder(name, scope).id : null,
        );
    }
}

/** 选好的那一项是哪个名字；新建时名字留空等于不放 */
export function mixFolderChoiceName(choice: MixFolderChoice): string | null {
    return "newName" in choice ? choice.newName.trim() || null : choice.name;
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
 * 按文件夹分一份列表，folders 只给这一处的。openId 为 null 是最外层：文件夹（置顶的在前，
 * 空的也在）加没分的；点进某个文件夹时只剩它里面的。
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
            .map((folder) => ({ folder, items: items.filter((item) => places[item.id] === folder.id) })),
        items: items.filter((item) => !known.has(places[item.id] ?? "")),
    };
}

/** 导入时选「新建文件夹」先填好的名字：文件名去掉后缀、下载时加的 (1)、和「（独家特调材料）」这类说明 */
export function mixFolderNameFromFile(fileName: string): string {
    return fileName
        .replace(/\.(json|png)$/i, "")
        .replace(/\s*\(\d+\)$/, "")
        .replace(/\.配方$/, "")
        .replace(/[（(]独家特调[^）)]*[）)]$/, "")
        .trim()
        .slice(0, 40);
}
