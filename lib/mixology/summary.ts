// lib/mixology/summary.ts
// 独家特调 · 剧情摘要：对局自己的一块记忆，和 Float 的记忆库互不相干。
//
// 打开后每轮回复末尾多写一段 <summary>（要求照搬剧情模式的总结提示词），
// 摘要就留在这一轮的正文里——编辑原始输出改了它，这一局的摘要跟着变，
// 滤网可以把它画进状态栏（车哉煦的 RECAP 页就是这么做的），没人接手时界面画成一个折叠条。
// 发给模型时：最近 N 轮带原文（回传原文），更早的每轮只带这段摘要，合成一条「前情提要」；
// 再早、过了短期记忆（memory.ts）的轮连摘要也不带。

import type { MixTurn } from "./types";

// 紧跟在 <details> 后面的 <summary> 是折叠块的标题（模型写的 HTML 里常有），不算剧情摘要；
// 摘要内容里也不许再出现 <summary>/<details>，免得从一处开标签一路吞到 HTML 里别的闭标签
const SUMMARY_BLOCK = /(?<!<details\b[^>]*>\s*)<summary>((?:(?!<\/?summary\b|<details\b)[\s\S])*?)<\/summary>/gi;
/** 流式中途还没写完的那一段：有开标签、一直到末尾都没有闭标签（HTML 注释里提到的不算） */
const SUMMARY_TAIL = /(?<!<details\b[^>]*>\s*)<summary>(?:(?!<\/?summary\b|<details\b|-->)[\s\S])*$/i;

/** 剧情模式的总结要求，改成特调的说法（不再提 recent_story，换成前情提要）。
 *  这是内置的那段；设置和本局记忆里剧情摘要下面能改（memory-prompts.ts） */
export const MIX_SUMMARY_RULE = [
    "<summary_format>",
    "- 每轮回复的最末尾（正文和所有状态栏之后）额外输出一个 <summary> 字段",
    "- <summary> 中写本轮剧情摘要，用于前情提要和记忆提取；只写本轮，不要总结前文",
    "- <summary> 保持简洁，概括关键事件、关系变化、情绪推进",
    "- 禁止在 <summary> 里输出时间戳或时间标签",
    "",
    "【模板】",
    "<summary>",
    "这里写本轮剧情摘要",
    "</summary>",
    "</summary_format>",
].join("\n");

/** 这一段正文里的剧情摘要（有多段取最后一段，没写就是空串） */
export function extractMixSummary(text: string): string {
    let last = "";
    for (const match of text.matchAll(SUMMARY_BLOCK)) last = match[1].trim();
    return last;
}

/** 去掉正文里写完了的摘要段，给界面画正文用 */
export function stripMixSummary(text: string): string {
    return text.replace(SUMMARY_BLOCK, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** 流式中途用：连同还没写完的那一截一起藏起来，落库后再画成折叠条 */
export function stripMixSummaryStreaming(text: string): string {
    return stripMixSummary(text).replace(SUMMARY_TAIL, "").trim();
}

/** 换掉正文里最后一段摘要；没有就接在末尾；传空串就删掉 */
export function replaceMixSummary(text: string, summary: string): string {
    const next = summary.trim();
    const blocks = [...text.matchAll(SUMMARY_BLOCK)];
    const last = blocks[blocks.length - 1];
    if (!last || last.index === undefined) {
        return next ? `${text.trimEnd()}\n\n<summary>\n${next}\n</summary>` : text;
    }
    const before = text.slice(0, last.index);
    const after = text.slice(last.index + last[0].length);
    if (!next) return `${before.trimEnd()}${after ? `\n\n${after.trimStart()}` : ""}`.trim();
    return `${before}<summary>\n${next}\n</summary>${after}`;
}

export type MixSummaryRow = {
    turnId: string;
    /** 开场白 / 第 3 轮 / 第 3 轮（续） */
    label: string;
    summary: string;
    /** 这一轮在回传窗口里（发原文），否则发摘要 */
    inWindow: boolean;
    /** 还在短期记忆里；过了就连摘要也不发 */
    inShort: boolean;
};

/**
 * 这一局每条 AI 回复一行：轮次按玩家发言数算（与对局列表的轮数同一口径），
 * 开场白单列，「继续」接写的那条记成同一轮的续。
 */
export function listMixSummaryRows(turns: MixTurn[], windowTurns: MixTurn[], shortTurns: MixTurn[]): MixSummaryRow[] {
    const inWindow = new Set(windowTurns.map((t) => t.id));
    const inShort = new Set(shortTurns.map((t) => t.id));
    const rows: MixSummaryRow[] = [];
    let round = 0;
    let lastRound = -1;
    for (const turn of turns) {
        if (turn.role === "user") {
            round += 1;
            continue;
        }
        if (turn.role !== "assistant") continue;
        const label = round === 0 ? "开场白" : `第 ${round} 轮${round === lastRound ? "（续）" : ""}`;
        lastRound = round;
        rows.push({ turnId: turn.id, label, summary: extractMixSummary(turn.text), inWindow: inWindow.has(turn.id), inShort: inShort.has(turn.id) });
    }
    return rows;
}

/** 回传窗口之外、还在短期记忆里的那些轮，摘要合成一条前情提要；一条摘要都没有就不发 */
export function buildMixRecap(turns: MixTurn[], windowTurns: MixTurn[], shortTurns: MixTurn[]): string {
    const lines = listMixSummaryRows(turns, windowTurns, shortTurns)
        .filter((row) => !row.inWindow && row.inShort && row.summary)
        .map((row) => `${row.label}：${row.summary.replace(/\s*\n\s*/g, " ")}`);
    if (!lines.length) return "";
    return ["<前情提要>", "更早的剧情只保留了每轮摘要，按时间顺序：", ...lines, "</前情提要>"].join("\n");
}
