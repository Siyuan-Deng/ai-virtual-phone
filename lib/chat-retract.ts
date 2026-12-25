import type { ChatMessage } from "./chat-storage";
import { messageMatchText, normalizeForMatch } from "./chat-reactions";

/**
 * 聊天撤回，两种，每次撤回时选：
 * - 撤回（retractOpen）：变成灰字「XX撤回了一条消息」，点一下展开原来那条、再点收起。两边都还看得到：
 *   提示词里原文照发，后面注明撤回了。
 * - 彻底撤回：谁都看不到原文了，提示词里只剩一句「XX撤回了一条消息」。以前撤回的都算这种。
 * 角色也能撤回自己发过的，总是还能点开看的那种：紧跟着写 [撤回] = 撤刚发的那条；[撤回:原文] = 按原文找更早的。
 */

type RetractFlags = Pick<ChatMessage, "isRetracted" | "retractOpen">;

/** 一次撤回写在第几条后面（编辑回复重建时用）：after = 前面有几条 */
export type PendingRetract = { after: number; quote: string; senderCharacterId?: string };

export function isFullyRetracted(msg: RetractFlags): boolean {
    return !!msg.isRetracted && !msg.retractOpen;
}

/** 提示词：彻底撤回的那条，换成这一句 */
export function formatFullRetractText(who: string): string {
    return `${who || "对方"}撤回了一条消息（内容看不到了）`;
}

/** 提示词：还能点开看的，接在原文后面的说明 */
export function formatOpenRetractNote(who: string): string {
    return `${who || "对方"}撤回了上面这条消息，不过点开还能看到原文`;
}

/** 提示词：把彻底撤回的消息换成一句系统提示，原文、照片、思维链都不带进去 */
export function maskFullyRetracted(messages: ChatMessage[], nameOf: (msg: ChatMessage) => string): ChatMessage[] {
    if (!messages.some(isFullyRetracted)) return messages;
    return messages.map(msg => (isFullyRetracted(msg) ? maskRetractedMessage(msg, nameOf(msg)) : msg));
}

export function maskRetractedMessage(msg: ChatMessage, who: string): ChatMessage {
    return {
        id: msg.id,
        sessionId: msg.sessionId,
        role: "system",
        content: formatFullRetractText(who),
        status: msg.status,
        createdAt: msg.createdAt,
        order: msg.order,
        origin: msg.origin,
    };
}

// ── [撤回:原文] ──

// 原文里可能又带一层方括号（[撤回:[表情包:猫猫]]）
const RETRACT_TAG_SOURCE = "\\[撤回(?:了)?(?:一条)?(?:消息)?(?:\\s*[：:]((?:\\[[^\\[\\]\\r\\n]*\\]|[^\\[\\]\\r\\n])*))?\\]";
const RETRACT_TAG_LINE_RE = new RegExp(`^${RETRACT_TAG_SOURCE}$`);

/** 让 [撤回:…] 自己占一段，前后的话各归各的气泡 */
export function isolateRetractTags(text: string): string {
    return text.replace(new RegExp(`\\s*(${RETRACT_TAG_SOURCE})\\s*`, "g"), "\n\n$1\n\n");
}

/** 这一段正好是 [撤回:…] 就返回里面的原文（没写原文是空字符串），不是就返回 null */
export function matchRetractTag(segment: string): string | null {
    const match = segment.match(RETRACT_TAG_LINE_RE);
    return match ? (match[1] || "").trim() : null;
}

export function formatRetractTag(quote: string): string {
    return quote ? `[撤回:${quote}]` : "[撤回]";
}

/** 「上一条」「刚才那条」这种说法，不是原文 */
const LATEST_QUOTE_RE = /^(?:我)?(?:上面?|刚才|刚刚|刚发|最后|前面?)?(?:的|发的)?(?:那|这|一)*条(?:消息)?$/;

/** [撤回] 没写原文，或者写的是「上一条」：撤刚发的那条 */
export function isLatestRetractQuote(quote: string): boolean {
    return !normalizeForMatch(quote) || LATEST_QUOTE_RE.test(quote.trim());
}

/** 按原文找是哪条（key 已经 normalizeForMatch 过）：从近往远，先一字不差的，再包含的 */
export function findByQuote(messages: readonly ChatMessage[], key: string): ChatMessage | null {
    const texts = messages.map(msg => normalizeForMatch(messageMatchText(msg)));
    for (let i = messages.length - 1; i >= 0; i -= 1) if (texts[i] && texts[i] === key) return messages[i];
    for (let i = messages.length - 1; i >= 0; i -= 1) if (texts[i] && texts[i].includes(key)) return messages[i];
    // 写的原文比那条还长（带了「表情包」「语音条」这种前缀，或者把两条连在一起写）：取对得上的里面最长的
    let best = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (texts[i].length >= 2 && key.includes(texts[i]) && (best < 0 || texts[i].length > texts[best].length)) best = i;
    }
    return best >= 0 ? messages[best] : null;
}

/**
 * 角色要撤回的是哪一条。candidates 是 TA 自己发过、还没撤回的气泡，按先后排。
 * 先在这次回复里找，再往前找；都对不上就算了，不乱撤别的。没写原文就是刚发的那条。
 */
export function findRetractTarget(
    candidates: readonly ChatMessage[],
    quote: string,
    isCurrentReply: (msg: ChatMessage) => boolean,
): ChatMessage | null {
    if (candidates.length === 0) return null;
    const current = candidates.filter(isCurrentReply);
    if (isLatestRetractQuote(quote)) return current[current.length - 1] ?? candidates[candidates.length - 1];
    const key = normalizeForMatch(quote);
    return findByQuote(current, key) ?? findByQuote(candidates, key);
}
