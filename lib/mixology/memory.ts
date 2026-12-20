// lib/mixology/memory.ts
// 独家特调 · 长期记忆与短期记忆，和 Float 外面那套记忆一个路数，但互不相干：
// - 长期记忆：每满 N 轮，另外请求一次，把那几轮总结成一条；每次生成都带上全部长期记忆。
// - 短期记忆：最多只带最近 N 轮，再早的轮原文和剧情摘要都不发。这 N 轮里哪几轮发原文、
//   哪几轮只发摘要，是剧情摘要那边的「回传原文」（summary.ts、MixSession.historyLimit）管的。
// 设置有一份统一的（独家特调「设置」），某一局单独改过的那几项用那一局自己的（修改方案 → 本局记忆）。
//
// 一局的记忆单独一个键存、不放进对局：总结在后台跑，写回对局会和正在生成的那一轮互相盖掉。

import { simpleLLMCall } from "../api-helpers";
import { kvGet, kvRemove, kvSet, registerKvMigration } from "../kv-db";
import type { ApiConfig } from "../settings-types";
import { estimateTokens } from "../token-counter";
import { applyMixMacros, MIX_DEFAULT_USER_NAME } from "./assembler";
import { fillMixLongMemoryPrompt, loadMixMemoryPrompt, type MixMemoryPromptKind } from "./memory-prompts";
import { getMixSession, MIX_SESSION_MEMORY_PREFIX } from "./storage";
import { stripMixSummary } from "./summary";
import { splitMixThink } from "./think";
import type { MixSession, MixTurn } from "./types";

const MEMORY_KEY = "mixology-memory";
registerKvMigration(MEMORY_KEY);

export const MIX_MEMORY_EVENT = "mixology-memory-change";

export const MIX_MEMORY_EVERY_MIN = 1;
export const MIX_MEMORY_EVERY_MAX = 100;
export const MIX_SHORT_ROUNDS_MIN = 1;
export const MIX_SHORT_ROUNDS_MAX = 200;

export type MixMemoryConfig = {
    /** 长期记忆：自动总结，并把总结发给模型 */
    longOn: boolean;
    /** 多少轮总结一次 */
    every: number;
    /** 短期记忆：最多带最近几轮（原文和摘要都算）；关着就是不限 */
    shortOn: boolean;
    shortRounds: number;
};

const DEFAULT_CONFIG: MixMemoryConfig = { longOn: false, every: 10, shortOn: false, shortRounds: 30 };

export type MixMemoryEntry = {
    id: string;
    content: string;
    /** 总结的是第几轮到第几轮（按玩家发言数，和对局列表同一口径；开场白算进第 1 轮） */
    fromRound: number;
    toRound: number;
    /** 头尾两条消息：回溯把它们删掉了，这条就作废（里面写着已经没发生的事） */
    fromTurnId: string;
    throughTurnId: string;
    createdAt: number;
    updatedAt: number;
};

type MixSessionMemory = {
    /** 这一局单独改过的几项；没改过的跟独家特调「设置」走 */
    config?: Partial<MixMemoryConfig>;
    /** 这一局单独改过的提示词（memory-prompts.ts）；清空了存空串，照样跟设置走 */
    prompts?: Partial<Record<MixMemoryPromptKind, string>>;
    entries: MixMemoryEntry[];
    /** 总结到哪条消息了。删掉一条记忆不会让那几轮又被总结一遍 */
    throughTurnId?: string;
    /** 上次总结失败的原因，成功一次就清掉 */
    error?: string;
};

const clampInt = (value: unknown, min: number, max: number, fallback: number) => {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : fallback;
};

function normalizeConfig(value: unknown): MixMemoryConfig {
    const raw = (value && typeof value === "object" ? value : {}) as Partial<MixMemoryConfig>;
    return {
        longOn: raw.longOn === true,
        every: clampInt(raw.every, MIX_MEMORY_EVERY_MIN, MIX_MEMORY_EVERY_MAX, DEFAULT_CONFIG.every),
        shortOn: raw.shortOn === true,
        shortRounds: clampInt(raw.shortRounds, MIX_SHORT_ROUNDS_MIN, MIX_SHORT_ROUNDS_MAX, DEFAULT_CONFIG.shortRounds),
    };
}

function readJson(key: string): unknown {
    if (typeof window === "undefined") return null;
    try {
        return JSON.parse(kvGet(key) || "null") as unknown;
    } catch {
        return null;
    }
}

function writeJson(key: string, value: unknown): void {
    if (typeof window === "undefined") return;
    try {
        kvSet(key, JSON.stringify(value));
    } catch {
        // 写不进去就只在本次打开期间生效
    }
}

function emitChange(sessionId: string, error?: string): void {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(MIX_MEMORY_EVENT, { detail: { sessionId, error } }));
}

// ---------- 设置 ----------

export const loadMixMemoryConfig = (): MixMemoryConfig => normalizeConfig(readJson(MEMORY_KEY));
export const saveMixMemoryConfig = (config: MixMemoryConfig): void => writeJson(MEMORY_KEY, normalizeConfig(config));

function loadSessionMemory(sessionId: string): MixSessionMemory {
    const raw = (readJson(MIX_SESSION_MEMORY_PREFIX + sessionId) ?? {}) as Partial<MixSessionMemory>;
    return {
        ...(raw.config && Object.keys(raw.config).length ? { config: raw.config } : {}),
        ...(raw.prompts && Object.keys(raw.prompts).length ? { prompts: raw.prompts } : {}),
        entries: Array.isArray(raw.entries) ? raw.entries : [],
        ...(raw.throughTurnId ? { throughTurnId: raw.throughTurnId } : {}),
        ...(raw.error ? { error: raw.error } : {}),
    };
}

function saveSessionMemory(sessionId: string, memory: MixSessionMemory): void {
    // 后台总结回来时这一局可能已经删了，别再写一份没主的
    if (!getMixSession(sessionId)) return;
    if (!memory.config && !memory.prompts && !memory.entries.length && !memory.throughTurnId && !memory.error) {
        kvRemove(MIX_SESSION_MEMORY_PREFIX + sessionId);
        return;
    }
    writeJson(MIX_SESSION_MEMORY_PREFIX + sessionId, memory);
}

/** 这一局单独改过的几项；一项都没改过就是 null */
export const loadMixSessionMemoryConfig = (sessionId: string): Partial<MixMemoryConfig> | null => loadSessionMemory(sessionId).config ?? null;

/** 这一局实际用的设置：单独改过的几项 → 独家特调「设置」里统一的 */
export const resolveMixMemoryConfig = (sessionId: string): MixMemoryConfig =>
    normalizeConfig({ ...loadMixMemoryConfig(), ...loadMixSessionMemoryConfig(sessionId) });

export function patchMixSessionMemoryConfig(sessionId: string, patch: Partial<MixMemoryConfig>): void {
    const memory = loadSessionMemory(sessionId);
    saveSessionMemory(sessionId, { ...memory, config: { ...memory.config, ...patch } });
    emitChange(sessionId);
}

/** 这一局改过的提示词（可能是空串）；没改过是 undefined */
export const loadMixSessionMemoryPrompt = (sessionId: string, kind: MixMemoryPromptKind): string | undefined =>
    loadSessionMemory(sessionId).prompts?.[kind];

/** 这一局实际用的提示词：这一局改过的 → 设置里的 → 内置的 */
export function resolveMixMemoryPrompt(kind: MixMemoryPromptKind, sessionId: string): string {
    const own = loadMixSessionMemoryPrompt(sessionId, kind);
    return own?.trim() ? own : loadMixMemoryPrompt(kind);
}

/** 边打边存；和设置里那份一样就不存，跟设置走 */
export function saveMixSessionMemoryPrompt(sessionId: string, kind: MixMemoryPromptKind, text: string): void {
    const { prompts, ...rest } = loadSessionMemory(sessionId);
    const next = { ...prompts };
    if (text === loadMixMemoryPrompt(kind)) delete next[kind];
    else next[kind] = text;
    saveSessionMemory(sessionId, Object.keys(next).length ? { ...rest, prompts: next } : rest);
    emitChange(sessionId);
}

/** 这一局有没有单独改过什么（轮数、开关、提示词） */
export function mixSessionMemoryOwn(sessionId: string): boolean {
    const { config, prompts } = loadSessionMemory(sessionId);
    return Boolean(config) || Boolean(prompts && Object.keys(prompts).length);
}

/** 还原成跟独家特调「设置」走（提示词一起） */
export function resetMixSessionMemoryConfig(sessionId: string): void {
    const { config: _config, prompts: _prompts, ...rest } = loadSessionMemory(sessionId);
    saveSessionMemory(sessionId, rest);
    emitChange(sessionId);
}

// ---------- 记忆条目 ----------

/** 头尾两条消息都还在的才算数；按剧情先后排 */
function validEntries(entries: MixMemoryEntry[], turns: MixTurn[]): MixMemoryEntry[] {
    const at = new Map(turns.map((t, i) => [t.id, i]));
    return entries
        .filter((e) => at.has(e.fromTurnId) && at.has(e.throughTurnId))
        .sort((a, b) => at.get(a.throughTurnId)! - at.get(b.throughTurnId)!);
}

export const listMixMemories = (session: MixSession): MixMemoryEntry[] => validEntries(loadSessionMemory(session.id).entries, session.turns);

export const mixMemoryLabel = (entry: Pick<MixMemoryEntry, "fromRound" | "toRound">): string =>
    entry.fromRound === entry.toRound ? `第 ${entry.fromRound} 轮` : `第 ${entry.fromRound}–${entry.toRound} 轮`;

export const loadMixMemoryError = (sessionId: string): string => loadSessionMemory(sessionId).error ?? "";

/** 手改一条；改成空的就是删掉 */
export function updateMixMemory(sessionId: string, entryId: string, content: string): void {
    const memory = loadSessionMemory(sessionId);
    const next = content.trim();
    saveSessionMemory(sessionId, {
        ...memory,
        entries: next
            ? memory.entries.map((e) => (e.id === entryId ? { ...e, content: next, updatedAt: Date.now() } : e))
            : memory.entries.filter((e) => e.id !== entryId),
    });
    emitChange(sessionId);
}

/** 发给模型的那一段；关着或一条都没有就是空串 */
export function buildMixLongMemory(session: MixSession): string {
    if (!resolveMixMemoryConfig(session.id).longOn) return "";
    const lines = listMixMemories(session).map((e) => `${mixMemoryLabel(e)}：${e.content.replace(/\s*\n\s*/g, " ")}`);
    if (!lines.length) return "";
    return ["<长期记忆>", "之前剧情的总结，按时间顺序：", ...lines, "</长期记忆>"].join("\n");
}

// ---------- 总结 ----------

type MixRound = { no: number; turns: MixTurn[] };

/** 还没总结过的轮（系统指令不算剧情，不进总结） */
function pendingRounds(session: MixSession, memory: MixSessionMemory): MixRound[] {
    const turns = session.turns;
    let through = turns.findIndex((t) => t.id === memory.throughTurnId);
    for (const entry of validEntries(memory.entries, turns)) {
        through = Math.max(through, turns.findIndex((t) => t.id === entry.throughTurnId));
    }
    const rounds: MixRound[] = [];
    let no = 0;
    turns.forEach((turn, i) => {
        if (turn.role === "user") no += 1;
        if (turn.role === "system" || i <= through) return;
        // 开场白并进第 1 轮
        const round = Math.max(1, no);
        const last = rounds[rounds.length - 1];
        if (last?.no === round) last.turns.push(turn);
        else rounds.push({ no: round, turns: [turn] });
    });
    return rounds;
}

/** 还有几轮没总结（最后一轮没等到回复的不算） */
export function countMixPendingRounds(session: MixSession): number {
    return finishedRounds(pendingRounds(session, loadSessionMemory(session.id))).length;
}

function finishedRounds(rounds: MixRound[]): MixRound[] {
    const last = rounds[rounds.length - 1];
    return last && !last.turns.some((t) => t.role === "assistant") ? rounds.slice(0, -1) : rounds;
}

/** 一次总结最多塞这么多 token 的剧情：一轮特别长的时候少总结几轮，别把接口撑爆 */
const BATCH_TOKEN_CAP = 60000;
const SUMMARY_TIMEOUT_MS = 300_000;

function roundText(round: MixRound, charName: string, userName: string): string {
    const lines = round.turns
        .map((t) => ({ who: t.role === "user" ? userName : charName, text: t.role === "user" ? t.text.trim() : stripMixSummary(t.text) }))
        .filter((line) => line.text)
        .map((line) => `${line.who}：${line.text}`);
    return lines.length ? `【第 ${round.no} 轮】\n${lines.join("\n")}` : "";
}

function takeBatch(rounds: MixRound[], every: number): MixRound[] {
    const batch: MixRound[] = [];
    let tokens = 0;
    for (const round of rounds.slice(0, every)) {
        tokens += round.turns.reduce((n, t) => n + estimateTokens(t.text), 0);
        if (batch.length && tokens > BATCH_TOKEN_CAP) break;
        batch.push(round);
    }
    return batch;
}

async function requestSummary(session: MixSession, batch: MixRound[], apiConfig: ApiConfig): Promise<string> {
    const userName = session.userName || MIX_DEFAULT_USER_NAME;
    const fromRound = batch[0].no;
    const toRound = batch[batch.length - 1].no;
    const events = batch.map((round) => roundText(round, session.charName, userName)).filter(Boolean).join("\n\n");
    if (!events) throw new Error("这几轮没有能总结的内容");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SUMMARY_TIMEOUT_MS);
    try {
        const result = await simpleLLMCall(
            apiConfig,
            [{
                role: "user",
                // 这一局改过的 → 设置里长期记忆下面那段 → 内置的
                content: fillMixLongMemoryPrompt(
                    resolveMixMemoryPrompt("long", session.id),
                    {
                        char: session.charName,
                        user: userName,
                        range: mixMemoryLabel({ fromRound, toRound }),
                        earliest: `第 ${fromRound} 轮`,
                        latest: `第 ${toRound} 轮`,
                        events,
                    },
                    (text) => applyMixMacros(text, session.charName, userName, session.state),
                ),
            }],
            { temperature: 0.3, signal: controller.signal, label: `独家特调长期记忆·${session.charName}` },
        );
        if (controller.signal.aborted) throw new Error("等太久了，没有回来");
        if (result.wasTruncated) throw new Error("总结没写完就被截断了");
        const content = splitMixThink(result.content ?? "").text.trim();
        if (!content) throw new Error(result.error || "模型没有给出内容");
        return content;
    } finally {
        clearTimeout(timer);
    }
}

/** 正在总结的对局 → 正在总结哪几轮（同一局同时只跑一个） */
const running = new Map<string, string>();
export const mixMemoryRunning = (sessionId: string): string => running.get(sessionId) ?? "";

/** 总结一批写成一条。总结期间剧情被回溯掉了就作废，返回 false */
async function summarizeBatch(session: MixSession, batch: MixRound[], apiConfig: ApiConfig): Promise<boolean> {
    const turns = batch.flatMap((round) => round.turns);
    const base = {
        fromRound: batch[0].no,
        toRound: batch[batch.length - 1].no,
        fromTurnId: turns[0].id,
        throughTurnId: turns[turns.length - 1].id,
    };
    running.set(session.id, mixMemoryLabel(base));
    emitChange(session.id);
    const content = await requestSummary(session, batch, apiConfig);
    const latest = getMixSession(session.id);
    if (!latest) return false;
    const ids = new Set(latest.turns.map((t) => t.id));
    if (turns.some((t) => !ids.has(t.id))) return false;
    const { error: _error, ...memory } = loadSessionMemory(session.id);
    const now = Date.now();
    saveSessionMemory(session.id, {
        ...memory,
        entries: [
            ...validEntries(memory.entries, latest.turns),
            { id: `mixmem_${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`, content, ...base, createdAt: now, updatedAt: now },
        ],
        throughTurnId: base.throughTurnId,
    });
    return true;
}

function recordFailure(sessionId: string, error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    saveSessionMemory(sessionId, { ...loadSessionMemory(sessionId), error: message });
    return message;
}

/**
 * 每次回复落库后叫一声：没总结过的满 N 轮就在后台总结一条。
 * 最后一轮先不算——它还可能重说。中途才打开长期记忆的老对局欠着很多轮，
 * 一次回复只补一条，免得一下子发出去一串请求；想一次补完用「现在总结」。
 */
export async function maybeSummarizeMixMemory(sessionId: string, apiConfig: ApiConfig | null): Promise<void> {
    if (running.has(sessionId) || !apiConfig) return;
    const session = getMixSession(sessionId);
    if (!session) return;
    const config = resolveMixMemoryConfig(session.id);
    if (!config.longOn) return;
    const settled = pendingRounds(session, loadSessionMemory(sessionId)).slice(0, -1);
    if (settled.length < config.every) return;
    let failed: string | undefined;
    try {
        await summarizeBatch(session, takeBatch(settled, config.every), apiConfig);
    } catch (error) {
        failed = recordFailure(sessionId, error);
    } finally {
        running.delete(sessionId);
        emitChange(sessionId, failed);
    }
}

/** 「现在总结」：没总结过的全部总结完，还是每 N 轮一条，剩下不满 N 轮的也写成一条。返回写了几条 */
export async function summarizeMixMemoryNow(sessionId: string, apiConfig: ApiConfig | null): Promise<number> {
    if (!apiConfig) throw new Error("还没有可用的 API");
    if (running.has(sessionId)) throw new Error("正在总结，等一下");
    let done = 0;
    try {
        for (;;) {
            const session = getMixSession(sessionId);
            if (!session) break;
            const pending = finishedRounds(pendingRounds(session, loadSessionMemory(sessionId)));
            if (!pending.length) break;
            if (!await summarizeBatch(session, takeBatch(pending, resolveMixMemoryConfig(session.id).every), apiConfig)) break;
            done += 1;
        }
        return done;
    } catch (error) {
        throw new Error(recordFailure(sessionId, error));
    } finally {
        running.delete(sessionId);
        emitChange(sessionId);
    }
}

/** 把一条记忆照原来那几轮重新总结一遍 */
export async function redoMixMemory(sessionId: string, entryId: string, apiConfig: ApiConfig | null): Promise<void> {
    if (!apiConfig) throw new Error("还没有可用的 API");
    if (running.has(sessionId)) throw new Error("正在总结，等一下");
    const session = getMixSession(sessionId);
    const entry = session && listMixMemories(session).find((e) => e.id === entryId);
    if (!session || !entry) throw new Error("这条记忆不在了");
    const from = session.turns.findIndex((t) => t.id === entry.fromTurnId);
    const through = session.turns.findIndex((t) => t.id === entry.throughTurnId);
    const batch = pendingRounds({ ...session, turns: session.turns.slice(0, through + 1) }, { entries: [] })
        .map((round) => ({ ...round, turns: round.turns.filter((t) => session.turns.indexOf(t) >= from) }))
        .filter((round) => round.turns.length);
    running.set(sessionId, mixMemoryLabel(entry));
    emitChange(sessionId);
    try {
        updateMixMemory(sessionId, entryId, await requestSummary(session, batch, apiConfig));
    } finally {
        running.delete(sessionId);
        emitChange(sessionId);
    }
}
