// lib/music-listen-chat.ts
// 「一起听」的话同步到聊天 App（音乐设置里的开关，默认关）：打开以后说的每一条都在 TA 的私聊里存一份，
// 聊天、剧情、记忆这些读聊天记录的地方就都看得到。在一起听里改、删，聊天里那份跟着改、删；反过来不管。

import {
    addChatContact,
    createOrGetSession,
    createResponseBatchId,
    deleteChatMessagesByIds,
    editChatMessage,
    findChatMessageById,
    loadChatContacts,
    loadChatMessages,
    loadChatSessions,
    pushChatMessage,
    type ChatMessage,
    type ChatSession,
} from "./chat-storage";
import { loadCharacters } from "./character-storage";
import { cancelFollowUp } from "./follow-up-service";
import { kvGet } from "./kv-db";
import { loadListenSession, resolveUserLabel, type ListenBubble } from "./music-listen-together";
import type { MusicTrack } from "./music-storage";

/** 同步过来的消息多带这一项；notice 是「正在一起听《…》」「结束了一起听」那行灰字 */
type ListenChatMessage = ChatMessage & { listenTogether?: { trackId: string; notice?: "start" | "end" } };
type NewChatMessage = Parameters<typeof pushChatMessage>[0] & Pick<ListenChatMessage, "listenTogether">;

function lastMessage(sessionId: string): ListenChatMessage | undefined {
    return loadChatMessages(sessionId).at(-1);
}

/** 自己删掉的好友（chat-storage 删好友时记的），不能因为同步又加回来 */
function isRemovedFriend(characterId: string): boolean {
    try {
        const removed: unknown = JSON.parse(kvGet("ai_phone_removed_contacts_v1") || "[]");
        return Array.isArray(removed) && removed.includes(characterId);
    } catch {
        return false;
    }
}

/** 打开着的聊天窗跟着刷新 */
function notifyChat(sessionId: string): void {
    window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId } }));
}

function push(message: NewChatMessage): ChatMessage {
    return pushChatMessage(message);
}

function pushNotice(session: ChatSession, trackId: string, notice: "start" | "end", text: (user: string, character: string) => string): void {
    const character = loadCharacters().find(item => item.id === session.contactId)?.name || "TA";
    push({
        sessionId: session.id,
        role: "user",
        // 存的是人设名字（进提示词用），聊天里显示时 {{user}} 换成「你」
        content: text(resolveUserLabel(session.contactId) || "我", character),
        mediaType: "group_admin_notice",
        listenTogether: { trackId, notice },
    });
}

/** 存一份到 characterId 的私聊，返回那条的 id。没开开关、已经结束、好友删掉了都不存 */
export function mirrorListenBubble(bubble: ListenBubble, track: MusicTrack, characterId: string): string | undefined {
    const { active, syncToChat } = loadListenSession();
    if (!syncToChat || !active) return undefined; // 已经结束了才回来的那句，只留在一起听里
    if (!loadChatContacts().some(contact => contact.characterId === characterId)) {
        if (isRemovedFriend(characterId)) return undefined;
        addChatContact(characterId);
    }
    const session = createOrGetSession(characterId);

    // 刚开始、换歌了、中间在聊天里说过别的：先写一行在听哪首
    const before = lastMessage(session.id)?.listenTogether;
    if (!before || before.notice === "end" || before.trackId !== track.id) {
        pushNotice(session, track.id, "start", (user, name) => `${user}和${name}正在一起听《${track.title}》`);
    }
    const isUser = bubble.kind === "user";
    if (isUser) cancelFollowUp(session.id); // 在一起听里说话了，也算回过 TA
    const message = push({
        sessionId: session.id,
        role: isUser ? "user" : "assistant",
        content: bubble.text,
        // 一次回了几条的算同一次回复
        ...(isUser ? {} : { responseBatchId: bubble.replyId ?? createResponseBatchId() }),
        listenTogether: { trackId: track.id },
    });
    notifyChat(session.id);
    return message.id;
}

export function editMirroredBubble(bubble: ListenBubble, text: string): void {
    const message = bubble.chatMessageId ? findChatMessageById(bubble.chatMessageId) : undefined;
    if (!message) return;
    editChatMessage(message.id, text);
    notifyChat(message.sessionId);
}

export function removeMirroredBubbles(bubbles: ListenBubble[]): void {
    const idsBySession = new Map<string, string[]>();
    for (const bubble of bubbles) {
        const message = bubble.chatMessageId ? findChatMessageById(bubble.chatMessageId) : undefined;
        if (message) idsBySession.set(message.sessionId, [...(idsBySession.get(message.sessionId) ?? []), message.id]);
    }
    for (const [sessionId, ids] of idsBySession) {
        deleteChatMessagesByIds(sessionId, ids);
        // 底下的话都删光了，「正在一起听」那行也不留
        const last = lastMessage(sessionId);
        if (last?.listenTogether?.notice === "start") deleteChatMessagesByIds(sessionId, [last.id]);
        notifyChat(sessionId);
    }
}

/** 结束一起听：聊天里最后还是一起听的话，补一行结束，TA 之后在聊天里就知道已经没在听了 */
export function mirrorListenEnd(characterIds: string[]): void {
    for (const characterId of characterIds) {
        const session = loadChatSessions().find(item => !item.isGroup && item.contactId === characterId);
        const last = session && lastMessage(session.id)?.listenTogether;
        if (!session || !last || last.notice) continue;
        pushNotice(session, last.trackId, "end", (user, name) => `${user}和${name}结束了一起听`);
        notifyChat(session.id);
    }
}

/** 一起听自己会放屏幕上的那几条，聊天记录里的同一条去掉，不然 TA 会看到两遍；底下没话了的「正在一起听」也去掉 */
export function withoutMirroredBubbles(history: ChatMessage[], bubbles: ListenBubble[]): ChatMessage[] {
    const shown = new Set(bubbles.map(bubble => bubble.chatMessageId).filter(Boolean));
    if (shown.size === 0) return history;
    const rest: ListenChatMessage[] = history.filter(message => !shown.has(message.id));
    return rest.filter((message, index) => message.listenTogether?.notice !== "start"
        || (rest[index + 1]?.listenTogether !== undefined && rest[index + 1].listenTogether?.notice !== "start"));
}
