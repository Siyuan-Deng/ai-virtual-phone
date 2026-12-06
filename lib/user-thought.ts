// {{user}}思维链：发消息时顺带写下的、没说出口的想法。
// 看不看由角色上一条回复里的隐藏标记决定，不多发请求；决定不看时内容完全不进提示词和记忆。
// 给模型的两段话都是用户在聊天主页自己写的，留空就什么都不发。

import type { ChatMessage } from "./chat-storage";
import { kvGet, kvRemove, kvSet } from "./kv-db";

export const USER_THOUGHT_PROMPTS_KEY = "ai_phone_chat_user_thought_prompts_v1";
export const USER_THOUGHT_PEEK_PREFIX = "ai_phone_chat_user_thought_peek:";
export const USER_THOUGHT_OPEN = "<user_thought>";
export const USER_THOUGHT_CLOSE = "</user_thought>";
export const USER_THOUGHT_PEEK_TAG = "user_thought_peek";

export type UserThoughtPrompts = {
    /** 角色看的那一轮才发，放在思维链前面 */
    prefix: string;
    /** 每轮都发，角色靠它决定下一条看不看 */
    decision: string;
};

export function userThoughtLabel(userName?: string | null): string {
    return `${userName || "用户"}思维链`;
}

export function loadUserThoughtPrompts(): UserThoughtPrompts {
    try {
        const parsed = JSON.parse(kvGet(USER_THOUGHT_PROMPTS_KEY) || "{}") as Partial<UserThoughtPrompts>;
        return { prefix: String(parsed.prefix ?? ""), decision: String(parsed.decision ?? "") };
    } catch {
        return { prefix: "", decision: "" };
    }
}

export function saveUserThoughtPrompts(prompts: UserThoughtPrompts): void {
    if (prompts.prefix.trim() || prompts.decision.trim()) kvSet(USER_THOUGHT_PROMPTS_KEY, JSON.stringify(prompts));
    else kvRemove(USER_THOUGHT_PROMPTS_KEY);
}

/** 这个聊天的角色上一次决定：下一条看不看。规则留空时一律不看 */
export function isUserThoughtPeeking(sessionId: string): boolean {
    return Boolean(loadUserThoughtPrompts().decision.trim()) && kvGet(USER_THOUGHT_PEEK_PREFIX + sessionId) === "1";
}

const STORY_USER_THOUGHT_ENABLED_KEY = "ai_phone_story_user_thought_enabled_v1";

/** 剧情的{{user}}思维链开关（侧栏，所有剧情共用，默认关）：关着请求里不带任何思维链的东西，「想法」也用不了 */
export function isStoryUserThoughtEnabled(): boolean {
    if (typeof window === "undefined") return false;
    return kvGet(STORY_USER_THOUGHT_ENABLED_KEY) === "1";
}

export function saveStoryUserThoughtEnabled(enabled: boolean): void {
    if (enabled) kvSet(STORY_USER_THOUGHT_ENABLED_KEY, "1");
    else kvRemove(STORY_USER_THOUGHT_ENABLED_KEY);
}

const STORY_USER_THOUGHT_BUTTON_HIDDEN_KEY = "ai_phone_story_user_thought_button_hidden_v1";

/**
 * 剧情输入栏的「想法」按钮显不显示：只管显示，不碰提示词（藏了照样能点头像写想法）。
 * 默认显示；思维链开关关着时一律算关（开关重新打开，回到这里记的样子）。
 */
export function isStoryUserThoughtButtonShown(): boolean {
    if (typeof window === "undefined") return false;
    return kvGet(STORY_USER_THOUGHT_BUTTON_HIDDEN_KEY) !== "1";
}

export function saveStoryUserThoughtButtonShown(shown: boolean): void {
    if (shown) kvRemove(STORY_USER_THOUGHT_BUTTON_HIDDEN_KEY);
    else kvSet(STORY_USER_THOUGHT_BUTTON_HIDDEN_KEY, "1");
}

const STORY_USER_THOUGHT_KEEP_OPEN_KEY = "ai_phone_story_user_thought_keep_open_v1";

/** 剧情的想法框常开（默认关）：进来就开着、发完不收，只有手动点「想法」或自己的头像才收起 */
export function isStoryUserThoughtKeepOpen(): boolean {
    if (typeof window === "undefined") return false;
    return kvGet(STORY_USER_THOUGHT_KEEP_OPEN_KEY) === "1";
}

export function saveStoryUserThoughtKeepOpen(keepOpen: boolean): void {
    if (keepOpen) kvSet(STORY_USER_THOUGHT_KEEP_OPEN_KEY, "1");
    else kvRemove(STORY_USER_THOUGHT_KEEP_OPEN_KEY);
}

/** 剧情窗口的「看不看」记在 story:会话ID 下，和聊天的会话分开（剧情请求也用它当 sessionId 走 llm 钩子） */
export function storyUserThoughtKey(storySessionId: string): string {
    return `story:${storySessionId}`;
}

export function saveUserThoughtPeek(sessionId: string, peek: boolean): void {
    kvSet(USER_THOUGHT_PEEK_PREFIX + sessionId, peek ? "1" : "0");
}

/** 模型收到的样子：思维链包一层放在消息前面，分得清哪句是想的、哪句是说出口的 */
export function formatUserThought(thought: string, content: string, prefix = ""): string {
    return [prefix, USER_THOUGHT_OPEN, thought, USER_THOUGHT_CLOSE, content].filter(Boolean).join("\n");
}

/**
 * 和聊天界面一样按「一串」给：连着发的几条用户消息算一串，这一串里角色看了的想法合在一起（一条一行），
 * 只放在这一串第一条前面，不标哪个想法是跟着哪句话的。没看的不带。
 * 按顺序把要进提示词的消息一条条交给返回的函数；不是用户的消息就把这一串断开。
 */
export function createUserThoughtRunAttacher(
    messages: ReadonlyArray<Pick<ChatMessage, "id" | "role" | "userThought" | "userThoughtSeen">>,
    prefix = "",
): (msg: Pick<ChatMessage, "id">, content: string) => string {
    const runOf = new Map<string, number>();
    const thoughts: string[][] = [];
    let run = -1;
    for (const msg of messages) {
        if (msg.role !== "user") {
            run = -1;
            continue;
        }
        if (run < 0) {
            run = thoughts.length;
            thoughts.push([]);
        }
        runOf.set(msg.id, run);
        const thought = msg.userThoughtSeen ? msg.userThought?.trim() : "";
        if (thought) thoughts[run].push(thought);
    }
    const attached = new Set<number>();
    return (msg, content) => {
        const index = runOf.get(msg.id);
        if (index === undefined || attached.has(index)) return content;
        attached.add(index);
        return thoughts[index].length > 0 ? formatUserThought(thoughts[index].join("\n"), content, prefix) : content;
    };
}
