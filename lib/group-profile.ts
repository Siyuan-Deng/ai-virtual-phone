import type { ChatMessage, ChatSession } from "./chat-storage";
import { findByQuote } from "./chat-retract";
import { normalizeForMatch } from "./chat-reactions";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";

/**
 * 一个群自己的资料：成员的群昵称、群头像、群里用的 API。都只管这个群。
 * 存的消息、提示词里的 [角色名] 还是大名；昵称只换显示，另外告诉模型大家叫什么。
 */

// ── 群头像 ──

/** 群头像和成员在这个聊天里换过的头像存在一起（session.avatarOverrides），群头像用这个 key */
export const GROUP_AVATAR_KEY = "group";

// ── 群昵称 ──

type NicknameSession = Pick<ChatSession, "isGroup" | "groupNicknames"> | null | undefined;

export function getGroupCharNickname(session: NicknameSession, characterId: string | undefined): string {
    if (!session?.isGroup || !characterId) return "";
    return session.groupNicknames?.[characterId]?.trim() || "";
}

/** 群里显示的名字：设了群昵称就是昵称，没设是大名 */
export function groupCharDisplayName(session: NicknameSession, characterId: string | undefined, name: string): string {
    return getGroupCharNickname(session, characterId) || name;
}

/** 大名 → 群昵称（只有设了昵称的） */
export function groupNicknameByName(session: NicknameSession, members: readonly { id: string; name: string }[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const member of members) {
        const nickname = getGroupCharNickname(session, member.id);
        if (nickname && nickname !== member.name) map.set(member.name, nickname);
    }
    return map;
}

/**
 * 认 [名字]: 用的名字表：大名在前，后面跟着群昵称（模型偶尔会写成昵称）。
 * 昵称和别人的大名、昵称重了就不认，免得算到别人头上。
 */
export function groupSpeakerNameMap(session: NicknameSession, members: readonly { id: string; name: string }[]): Map<string, string> {
    const map = new Map(members.map(member => [member.name, member.id]));
    const nicknames = members.map(member => getGroupCharNickname(session, member.id));
    members.forEach((member, index) => {
        const nickname = nicknames[index];
        if (!nickname || map.has(nickname) || nicknames.filter(item => item === nickname).length > 1) return;
        map.set(nickname, member.id);
    });
    return map;
}

type NicknamePair = { name: string; nickname: string; isUser?: boolean };

/** 告诉模型群里各人显示的昵称；一个都没设就不加 */
export function buildGroupNicknamePrompt(pairs: readonly NicknamePair[]): string {
    const lines = pairs
        .filter(pair => pair.nickname && pair.nickname !== pair.name)
        .map(pair => `${pair.name}${pair.isUser ? "（用户本人）" : ""}：${pair.nickname}`);
    if (lines.length === 0) return "";
    return [
        "<group_nicknames>",
        "群成员在这个群里显示的昵称（大名：昵称）：",
        ...lines,
        "大家在群里看到的是昵称，聊天内容里可以用昵称称呼或@对方。输出格式里的 [角色名] 和红包、转账、拍一拍等动作里的名字仍然写大名。",
        "</group_nicknames>",
    ].join("\n");
}

const NAMED_ACTION_RE = /\[[^\[\]\r\n]{1,80}(?:领取了|退回了|接受了|拒收了|拒绝了|代付了|拍了拍|移出了群聊|加入了群聊|禁言|管理员|转让给了)[^\[\]\r\n]{0,40}\]/g;

/** 模型在 [A领取了B的红包] 这类动作里写了昵称：换回大名，不然对不上是谁 */
export function restoreNamesInGroupActions(text: string, pairs: readonly NicknamePair[]): string {
    const swaps = new Map<string, string>();
    for (const pair of pairs) if (pair.nickname && pair.nickname !== pair.name) swaps.set(pair.nickname, pair.name);
    // 大名本身不动：昵称是大名的一部分时（「川」和「林川」）不会拆坏
    for (const pair of pairs) swaps.set(pair.name, pair.name);
    if ([...swaps].every(([from, to]) => from === to)) return text;
    const names = [...swaps.keys()].filter(Boolean).sort((a, b) => b.length - a.length)
        .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const nameRe = new RegExp(names.join("|"), "g");
    return text.replace(NAMED_ACTION_RE, tag => tag.replace(nameRe, hit => swaps.get(hit) ?? hit));
}

// ── 群里用的 API（整个群一个：所有角色在一次请求里一起回复）──

/** 这个群单独选的 API；没选（或选的已经删了）是 undefined */
export function getGroupOwnApiId(session: Pick<ChatSession, "isGroup" | "groupApiConfigId"> | null | undefined): string | undefined {
    const id = session?.isGroup ? session.groupApiConfigId : undefined;
    return id && loadApiConfigs().some(config => config.id === id) ? id : undefined;
}

/** 没单独选时用的那个（全局默认）：「继承：xx」 */
export function inheritedGroupApiLabel(): string {
    const id = resolveBinding(loadBindingConfig(), undefined, "group_chat").apiConfigId;
    const api = id ? loadApiConfigs().find(config => config.id === id) : undefined;
    return api ? `继承：${api.name || api.provider}` : "继承默认";
}

export function groupApiLabel(session: Pick<ChatSession, "isGroup" | "groupApiConfigId">): string {
    const own = getGroupOwnApiId(session);
    const api = own ? loadApiConfigs().find(config => config.id === own) : undefined;
    return api ? (api.name || api.provider) : inheritedGroupApiLabel();
}

// ── 引用的是谁 ──

const QUOTE_LOOKBACK = 200;

function isQuotable(msg: ChatMessage): boolean {
    if (msg.role !== "user" && msg.role !== "assistant") return false;
    if (msg.mediaType === "tool_call" || msg.mediaType === "tool_notice" || msg.mediaType === "tool_result"
        || msg.mediaType === "poke" || msg.mediaType === "reaction" || msg.mediaType === "group_admin_notice") return false;
    return true;
}

/** 按原文找到过的记住（消息对象换了会重新找），长聊天里不用每来一条就全部重找 */
const quoteTargetCache = new WeakMap<ChatMessage, ChatMessage>();

/**
 * 群里每条引用引的是哪条消息：我点的引用记了消息 id；角色写的 [引用:原文]（和原消息已经删掉的）按原文往前找。
 * 找不到的不在结果里。
 */
export function resolveGroupQuotes(messages: readonly ChatMessage[]): Map<string, ChatMessage> {
    const byId = new Map(messages.map(msg => [msg.id, msg]));
    const found = new Map<string, ChatMessage>();
    messages.forEach((msg, index) => {
        if (msg.mediaType !== "quote" || !msg.mediaData?.quotePreview) return;
        // 被显示正则拆开的气泡，id 后面带 __display_n
        const quotedId = msg.mediaData.quoteMessageId?.replace(/__display_\d+$/, "");
        const direct = (quotedId ? byId.get(quotedId) : undefined) ?? quoteTargetCache.get(msg);
        if (direct) { found.set(msg.id, direct); return; }
        const key = normalizeForMatch(msg.mediaData.quotePreview);
        if (!key) return;
        const role = msg.mediaData.quoteRole;
        const before = messages.slice(Math.max(0, index - QUOTE_LOOKBACK), index)
            .filter(item => isQuotable(item) && (!role || item.role === role));
        const target = findByQuote(before, key);
        if (!target) return;
        quoteTargetCache.set(msg, target);
        found.set(msg.id, target);
    });
    return found;
}
