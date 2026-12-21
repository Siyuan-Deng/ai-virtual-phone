"use client";

// 用户身份文件夹：和 API 配置、世界书的文件夹一样，只用来分组（UserIdentity.folderId）。
// 删文件夹时里面的身份回到「未分类」，不会跟着删。存取共用 lib/item-folders。

import { registerKvMigration } from "./kv-db";
import { createItemFolder, loadItemFolders, saveItemFolders, type ItemFolder } from "./item-folders";

const FOLDERS_KEY = "ai_phone_user_identity_folders_v1";
registerKvMigration(FOLDERS_KEY);

export type UserIdentityFolder = ItemFolder;

export function loadUserIdentityFolders(): UserIdentityFolder[] {
    return loadItemFolders(FOLDERS_KEY);
}

export function saveUserIdentityFolders(folders: UserIdentityFolder[]): void {
    saveItemFolders(FOLDERS_KEY, folders);
}

export function createUserIdentityFolder(name: string): UserIdentityFolder {
    return createItemFolder("uidf", name);
}
