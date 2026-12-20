// lib/mixology/memory-prompts.ts
// 独家特调 · 记忆提示词，两段：
// - long：长期记忆每满 N 轮另外请求一次总结时发的那段（memory.ts）。
// - short：开了剧情摘要的对局每轮都带的那段要求，让模型在回复末尾写 <summary>（engine.ts）。
// 设置里那份（长期记忆 / 自动摘要的开关下面）所有对局默认都用；某一局在「本局记忆」里改了就用它自己的（memory.ts）。
// 只存改过的；没改过、清空了都用内置的，内置的就是原来写死的那两段。
// 另外能存好几套随时换（和阅读的提示词一样），设置和每一局用的是同一批。

import { kvGet, kvSet, registerKvMigration } from "../kv-db";
import { MIX_SUMMARY_RULE } from "./summary";

const PROMPTS_KEY = "mixology-memory-prompts";
const SETS_KEY = "mixology-memory-prompt-sets";
registerKvMigration(PROMPTS_KEY);
registerKvMigration(SETS_KEY);

export type MixMemoryPromptKind = "long" | "short";

/** 内置的长期记忆提示词：和 Float 外面记忆库的总结提示词一个写法，把聊天、朋友圈那些换成剧情 */
export const MIX_LONG_MEMORY_PROMPT = [
    "你是一个记忆整理助手。根据以下剧情记录，创建一段简洁的事实性总结。",
    "",
    "角色：{{char}}",
    "用户：{{user}}",
    "范围：{{range}}",
    "",
    "剧情记录：",
    "{{events}}",
    "",
    "要求：",
    "- 用第三人称描述{{char}}和{{user}}之间的互动",
    "- 保留关键事实：提到的名字、做出的承诺、情感变化、关系里程碑",
    "- 保留{{user}}透露过的具体信息（生日、偏好、习惯）",
    "- 保留还没了结的事和约定",
    "- 只写剧情记录里有的内容",
    "- 100-200字",
    "- 不要包含格式标记",
    "",
    "总结：",
].join("\n");

export const MIX_MEMORY_PROMPT_DEFAULTS: Record<MixMemoryPromptKind, string> = {
    long: MIX_LONG_MEMORY_PROMPT,
    short: MIX_SUMMARY_RULE,
};

function readOwn(): Partial<Record<MixMemoryPromptKind, string>> {
    try {
        const raw = JSON.parse(kvGet(PROMPTS_KEY) || "null") as Record<string, unknown> | null;
        const own: Partial<Record<MixMemoryPromptKind, string>> = {};
        for (const kind of ["long", "short"] as const) {
            if (typeof raw?.[kind] === "string" && raw[kind].trim()) own[kind] = raw[kind];
        }
        return own;
    } catch {
        return {};
    }
}

/** 现在用的那一段：改过的，否则内置的 */
export const loadMixMemoryPrompt = (kind: MixMemoryPromptKind): string => readOwn()[kind] ?? MIX_MEMORY_PROMPT_DEFAULTS[kind];

/** 边打边存；清空或者和内置的一样就不存，用回内置的 */
export function saveMixMemoryPrompt(kind: MixMemoryPromptKind, text: string): void {
    const own = readOwn();
    if (!text.trim() || text === MIX_MEMORY_PROMPT_DEFAULTS[kind]) delete own[kind];
    else own[kind] = text;
    kvSet(PROMPTS_KEY, JSON.stringify(own));
}

/**
 * 长期记忆总结请求：{{range}} 第几轮到第几轮（{{earliest}}/{{latest}} 也认，外面记忆库的提示词贴进来能直接用），
 * {{char}}/{{user}} 换成名字，{{events}} 换成那几轮剧情；没写 {{events}} 就把剧情接在最后。
 */
export function fillMixLongMemoryPrompt(
    template: string,
    vars: { char: string; user: string; range: string; earliest: string; latest: string; events: string },
    applyMacros: (text: string) => string,
): string {
    const text = applyMacros(
        template
            .replace(/\{\{\s*range\s*\}\}/gi, () => vars.range)
            .replace(/\{\{\s*earliest\s*\}\}/gi, () => vars.earliest)
            .replace(/\{\{\s*latest\s*\}\}/gi, () => vars.latest),
    );
    return /\{\{\s*events\s*\}\}/i.test(text)
        ? text.replace(/\{\{\s*events\s*\}\}/gi, () => vars.events)
        : `${text.trimEnd()}\n\n剧情记录：\n${vars.events}`;
}

// ---------- 存好的几套 ----------

export type MixMemoryPromptSet = {
    id: string;
    kind: MixMemoryPromptKind;
    name: string;
    text: string;
    createdAt: number;
};

/** 每段最多存这么多套 */
const SETS_LIMIT = 40;

function readSets(): MixMemoryPromptSet[] {
    try {
        const parsed = JSON.parse(kvGet(SETS_KEY) || "[]") as unknown;
        return Array.isArray(parsed)
            ? parsed.filter((s): s is MixMemoryPromptSet => Boolean(s) && typeof s.id === "string" && typeof s.text === "string" && (s.kind === "long" || s.kind === "short"))
            : [];
    } catch {
        return [];
    }
}

export const listMixMemoryPromptSets = (kind: MixMemoryPromptKind): MixMemoryPromptSet[] => readSets().filter((s) => s.kind === kind);

/** 同名的直接覆盖：再存一次一般是想更新那一套 */
export function saveMixMemoryPromptSet(kind: MixMemoryPromptKind, name: string, text: string): MixMemoryPromptSet {
    const trimmed = name.trim().slice(0, 30) || "未命名";
    const all = readSets();
    const existing = all.find((s) => s.kind === kind && s.name === trimmed);
    const set: MixMemoryPromptSet = existing
        ? { ...existing, text, createdAt: Date.now() }
        : { id: `mixprompt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind, name: trimmed, text, createdAt: Date.now() };
    const rest = all.filter((s) => s.id !== set.id);
    const sameKind = rest.filter((s) => s.kind === kind).slice(-(SETS_LIMIT - 1));
    kvSet(SETS_KEY, JSON.stringify([...rest.filter((s) => s.kind !== kind), ...sameKind, set]));
    return set;
}

export function deleteMixMemoryPromptSet(id: string): void {
    kvSet(SETS_KEY, JSON.stringify(readSets().filter((s) => s.id !== id)));
}
