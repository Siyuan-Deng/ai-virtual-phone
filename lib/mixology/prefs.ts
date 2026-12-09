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

// ── 存好的系统指令（所有对局共用）：指令模式输入栏上面那排、修改方案的快捷指令里各摆一份 ──
const QUICK_INSTRUCTIONS_KEY = "mixology-quick-instructions";
registerKvMigration(QUICK_INSTRUCTIONS_KEY);
const MAX_QUICK_INSTRUCTIONS = 40;
const MAX_QUICK_INSTRUCTION_LENGTH = 1000;

export function loadMixQuickInstructions(): string[] {
    if (typeof window === "undefined") return [];
    try {
        const parsed = JSON.parse(kvGet(QUICK_INSTRUCTIONS_KEY) || "[]") as unknown;
        return Array.isArray(parsed)
            ? parsed.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, MAX_QUICK_INSTRUCTIONS)
            : [];
    } catch {
        return [];
    }
}

/** 存一份（去重、去空、截长），返回存下来的样子 */
export function saveMixQuickInstructions(list: string[]): string[] {
    const seen = new Set<string>();
    const next = list
        .map((item) => item.trim().slice(0, MAX_QUICK_INSTRUCTION_LENGTH))
        .filter((item) => item && !seen.has(item) && seen.add(item))
        .slice(0, MAX_QUICK_INSTRUCTIONS);
    if (typeof window !== "undefined") {
        try {
            if (next.length) kvSet(QUICK_INSTRUCTIONS_KEY, JSON.stringify(next));
            else kvRemove(QUICK_INSTRUCTIONS_KEY);
        } catch {
            // 写不进去就只在本次打开期间生效
        }
    }
    return next;
}

export const loadMixFloatPresetOn = () => loadFlag(FLOAT_PRESET_KEY);
export const saveMixFloatPresetOn = (on: boolean) => saveFlag(FLOAT_PRESET_KEY, on);
export const loadMixSummaryDefault = () => loadFlag(SUMMARY_DEFAULT_KEY);
export const saveMixSummaryDefault = (on: boolean) => saveFlag(SUMMARY_DEFAULT_KEY, on);
