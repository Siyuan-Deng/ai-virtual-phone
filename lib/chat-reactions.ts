import type { ChatMessage, ChatSession } from "./chat-storage";

/**
 * 聊天贴表情（回应）。
 * - {{user}} 贴给角色消息的：存在那条角色消息的 userReaction 上；同时跟角色那边一样落一条 mediaType "reaction"
 *   的提示（role user），界面上是「你回应了XX的消息：💗」灰字。这条提示只给人看，不进提示词（提示词里已经有
 *   「我给上面这条消息贴了表情」）；取消 / 换表情时旧提示删掉，删掉提示时表情也跟着清掉，两边同进同出。
 * - 角色贴给 {{user}} 消息的：AI 回复里的 [回应:表情:原文]，存成一条 mediaType "reaction" 的消息，
 *   界面上是「XX回应了你的消息：💗」灰字，同时在被回应的那条下面出小方框。
 *   被回应的是哪条从这条提示上算（reactionTargetId，没有就按原文找），所以删掉 / 重试那一轮时
 *   提示没了，小方框也跟着没了，不会留脏数据。
 */

export const DEFAULT_QUICK_REACTIONS = ["💗", "❕", "💦"] as const;

/** 苹果的 ❕ ❔ 是白色的，白底 / 浅灰底上几乎看不见，显示时压暗 */
const WHITE_GLYPH_EMOJIS = new Set(["❕", "❔"]);

export function stripEmojiVariation(emoji: string): string {
    return emoji.replace(/[︎️]/g, "").trim();
}

export function isWhiteGlyphEmoji(emoji: string): boolean {
    return WHITE_GLYPH_EMOJIS.has(stripEmojiVariation(emoji));
}

export function isEmojiLike(text: string): boolean {
    return /\p{Extended_Pictographic}/u.test(text) || WHITE_GLYPH_EMOJIS.has(stripEmojiVariation(text));
}

export function getQuickReactions(session: Pick<ChatSession, "quickReactions"> | null | undefined): string[] {
    const list = session?.quickReactions;
    if (Array.isArray(list) && list.length === DEFAULT_QUICK_REACTIONS.length && list.every(item => typeof item === "string" && item.trim())) {
        return list.map(item => item.trim());
    }
    return [...DEFAULT_QUICK_REACTIONS];
}

/** 角色能贴的表情（TA 的回应表情）：不限数量；没设过 = 💗❕💦 */
export function getCharReactions(session: Pick<ChatSession, "charReactions"> | null | undefined): string[] {
    const list = (session?.charReactions || []).filter(item => typeof item === "string" && item.trim()).map(item => item.trim());
    return list.length > 0 ? list : [...DEFAULT_QUICK_REACTIONS];
}

/** {{quickReactions}} 宏：角色能贴的表情「💗、❕、💦」（宏名沿用，内容是 TA 的回应表情，不是双击用的快捷回应） */
export function formatQuickReactionsForPrompt(session: Pick<ChatSession, "charReactions"> | null | undefined): string {
    return getCharReactions(session).join("、");
}

/** 模型写的表情对上快捷表情里的哪一个（忽略 FE0F 之类的变体符）；对不上返回 null */
export function matchAllowedReaction(emoji: string, allowed: readonly string[]): string | null {
    const key = stripEmojiVariation(emoji);
    if (!key) return null;
    return allowed.find(item => stripEmojiVariation(item) === key) ?? null;
}

export function formatReactionNoticeText(reactorName: string, emoji: string): string {
    return `${reactorName || "对方"}回应了你的消息：${emoji}`;
}

/** {{user}} 贴表情那条提示：跟角色的「XX回应了你的消息」同一个说法，反过来 */
export function formatUserReactionNoticeText(userName: string, targetName: string, emoji: string): string {
    return `${userName || "我"}回应了${targetName || "对方"}的消息：${emoji}`;
}

/** {{user}} 自己贴表情时落的那条灰字提示（不是角色贴的） */
export function isUserReactionNotice(msg: Pick<ChatMessage, "role" | "mediaType">): boolean {
    return msg.role === "user" && msg.mediaType === "reaction";
}

/** 提示词里 {{user}} 贴的表情：跟撤回提示一样，接在那条消息后面 */
export function formatUserReactionNote(userName: string, emoji: string): string {
    return `${userName || "我"}给上面这条消息贴了表情：${emoji}`;
}

export function normalizeForMatch(text: string): string {
    return text
        .replace(/\s+/g, "")
        .replace(/[，。！？、,.!?…~～"“”'‘’「」『』()（）【】\[\]:：;；]/g, "")
        .toLowerCase();
}

export function messageMatchText(msg: ChatMessage): string {
    return msg.content || String(msg.mediaData?.label ?? "");
}

function isReactableUserMessage(msg: ChatMessage): boolean {
    if (msg.role !== "user" || msg.isRetracted) return false;
    if (msg.mediaType === "tool_result" || msg.mediaType === "tool_notice" || msg.mediaType === "tool_call"
        || msg.mediaType === "memory_write_request" || msg.mediaType === "poke" || msg.mediaType === "reaction"
        || msg.mediaType === "system_instruction") return false;
    return true;
}

/**
 * 角色回应的是 {{user}} 的哪条消息：在这条回应之前的 {{user}} 消息里，从近往远找原文对得上的；
 * 都对不上就算最近那条（角色多半是在回应刚说的话）。
 */
export function resolveReactionTarget(messagesBefore: readonly ChatMessage[], preview: string): ChatMessage | null {
    const candidates = messagesBefore.filter(isReactableUserMessage);
    if (candidates.length === 0) return null;
    const key = normalizeForMatch(preview || "");
    if (key) {
        for (let i = candidates.length - 1; i >= 0; i -= 1) {
            const text = normalizeForMatch(messageMatchText(candidates[i]));
            if (!text) continue;
            if (text.includes(key) || (text.length >= 2 && key.includes(text))) return candidates[i];
        }
    }
    return candidates[candidates.length - 1];
}

export type ReactionChip = { emoji: string; count: number };

/**
 * 每条消息下面的小方框：messageId → [{emoji, count}]。
 * 同一个人对同一条只算最后一次；同一个表情合在一起计数。
 */
export function collectReactionChips(messages: readonly ChatMessage[]): Map<string, ReactionChip[]> {
    // targetId → reactorKey → emoji（Map 保持插入顺序，先贴的排前面）
    const byTarget = new Map<string, Map<string, string>>();
    const put = (targetId: string, reactorKey: string, emoji: string) => {
        let reactors = byTarget.get(targetId);
        if (!reactors) {
            reactors = new Map();
            byTarget.set(targetId, reactors);
        }
        reactors.delete(reactorKey);
        reactors.set(reactorKey, emoji);
    };

    messages.forEach((msg, index) => {
        if (msg.userReaction && msg.role === "assistant") {
            put(msg.id, "user", msg.userReaction);
        }
        // {{user}} 自己那条提示只是灰字，小方框按上面的 userReaction 算
        if (msg.mediaType === "reaction" && !msg.isRetracted && !isUserReactionNotice(msg)) {
            const emoji = msg.mediaData?.reactionEmoji;
            if (!emoji) return;
            const stored = msg.mediaData?.reactionTargetId;
            const targetId = stored && messages.some(m => m.id === stored)
                ? stored
                : resolveReactionTarget(messages.slice(0, index), msg.mediaData?.reactionPreview || "")?.id;
            if (!targetId) return;
            const reactorKey = msg.senderCharacterId || msg.mediaData?.reactionBy || "char";
            put(targetId, `char:${reactorKey}`, emoji);
        }
    });

    const result = new Map<string, ReactionChip[]>();
    for (const [targetId, reactors] of byTarget) {
        const chips: ReactionChip[] = [];
        for (const emoji of reactors.values()) {
            const key = stripEmojiVariation(emoji);
            const existing = chips.find(chip => stripEmojiVariation(chip.emoji) === key);
            if (existing) existing.count += 1;
            else chips.push({ emoji, count: 1 });
        }
        if (chips.length > 0) result.set(targetId, chips);
    }
    return result;
}
