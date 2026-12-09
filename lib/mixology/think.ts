// lib/mixology/think.ts
// 独家特调 · 思维链：接口单独回传的 reasoning，或者模型直接写在正文最前面的 <think>…</think>，
// 都收进这一轮的 think 字段——不进正文、不回传给模型，对局里画成一颗可以点开的折叠条（.mix-think）。

const LEADING_THINK = /^\s*<(think|thinking|reasoning)>([\s\S]*?)<\/\1>\s*/i;
const LEADING_THINK_OPEN = /^\s*<(think|thinking|reasoning)>([\s\S]*)$/i;
/** 流式刚开头、标签还没写完的那几个字（「<thi」）：先别露出来 */
const HALF_TAG = /^\s*<[a-z]{0,9}$/i;

/** 把正文最前面的思维链块拆出来；没有就原样返回 */
export function splitMixThink(raw: string): { think: string; text: string } {
    const match = LEADING_THINK.exec(raw);
    if (!match) return { think: "", text: raw };
    return { think: match[2].trim(), text: raw.slice(match[0].length) };
}

/**
 * 流式途中的版本：开头的 <think> 还没闭合也先拆出来（open = 还在想），
 * 免得半截标签被正文解析当成 HTML 片段画出来。
 */
export function splitMixThinkStreaming(partial: string): { think: string; text: string; open: boolean } {
    const closed = LEADING_THINK.exec(partial);
    if (closed) return { think: closed[2].trim(), text: partial.slice(closed[0].length), open: false };
    const open = LEADING_THINK_OPEN.exec(partial);
    if (open) return { think: open[2].trim(), text: "", open: true };
    if (HALF_TAG.test(partial)) return { think: "", text: "", open: false };
    return { think: "", text: partial, open: false };
}
