// lib/mixology/prefs.ts
// 独家特调 · 全局设置（吧台 / 对局页右上角的齿轮）。两个开关都默认关，开了才存一个 "1"。

import { kvGet, kvRemove, kvSet, registerKvMigration } from "../kv-db";

/** 对局要不要带上 Float 设置里的全局默认预设的提示词条目 */
const FLOAT_PRESET_KEY = "mixology-float-preset";
/** 新开的对局是不是默认打开剧情摘要 */
const SUMMARY_DEFAULT_KEY = "mixology-summary-default";
registerKvMigration(FLOAT_PRESET_KEY);
registerKvMigration(SUMMARY_DEFAULT_KEY);

function loadFlag(key: string): boolean {
    if (typeof window === "undefined") return false;
    try {
        return kvGet(key) === "1";
    } catch {
        return false;
    }
}

function saveFlag(key: string, on: boolean): void {
    if (typeof window === "undefined") return;
    try {
        if (on) kvSet(key, "1");
        else kvRemove(key);
    } catch {
        // 写不进去就只在本次打开期间生效
    }
}

export const loadMixFloatPresetOn = () => loadFlag(FLOAT_PRESET_KEY);
export const saveMixFloatPresetOn = (on: boolean) => saveFlag(FLOAT_PRESET_KEY, on);
export const loadMixSummaryDefault = () => loadFlag(SUMMARY_DEFAULT_KEY);
export const saveMixSummaryDefault = (on: boolean) => saveFlag(SUMMARY_DEFAULT_KEY, on);
