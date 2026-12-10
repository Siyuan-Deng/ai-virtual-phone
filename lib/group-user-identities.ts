import type { ChatMessage, ChatSession } from "./chat-storage";
import { loadUserIdentities } from "./settings-storage";
import type { UserIdentity } from "@/components/settings/user-identity";

/**
 * 双 user 群聊：一个群里我可以用好几个身份（面具）跟角色聊。
 * - 群上存 userIdentityIds（建群时选的顺序，第一个是主身份），activeUserIdentityId 是现在以谁发言。
 * - {{user}} 的消息存 senderIdentityId；老消息没有 = 主身份。
 * - 群主 / 管理员 / 禁言还是一个「我」（"self"），几个身份一起算。
 * 没选过身份的老群、围观群：这里全返回空，照旧用绑定的那一个人设。
 */

type GroupUserSession = Pick<ChatSession, "isGroup" | "isSpectator" | "userIdentityIds" | "activeUserIdentityId">;

/** 这个群里我用的身份（还存在的那些，按选的顺序） */
export function getGroupUserIdentities(
    session: GroupUserSession | null | undefined,
    all: UserIdentity[] = loadUserIdentities(),
): UserIdentity[] {
    if (!session?.isGroup || session.isSpectator) return [];
    const ids = session.userIdentityIds || [];
    if (ids.length === 0) return [];
    return ids.map(id => all.find(identity => identity.id === id)).filter((identity): identity is UserIdentity => Boolean(identity));
}

/** 两个及以上身份才算双 user 群：才有切换发言、左边那种消息 */
export function isMultiUserGroup(session: GroupUserSession | null | undefined, all?: UserIdentity[]): boolean {
    return getGroupUserIdentities(session, all).length > 1;
}

/** 现在以谁发言；没选过身份的群返回 null（调用方照旧用绑定的人设） */
export function getActiveGroupUserIdentity(
    session: GroupUserSession | null | undefined,
    all?: UserIdentity[],
): UserIdentity | null {
    const list = getGroupUserIdentities(session, all);
    if (list.length === 0) return null;
    return list.find(identity => identity.id === session?.activeUserIdentityId) || list[0];
}

/** {{user}} 这条消息是哪个身份发的；没记（老消息）或那个身份删掉了 = 主身份 */
export function getGroupMessageUserIdentity(
    session: GroupUserSession | null | undefined,
    msg: Pick<ChatMessage, "senderIdentityId">,
    all?: UserIdentity[],
): UserIdentity | null {
    const list = getGroupUserIdentities(session, all);
    if (list.length === 0) return null;
    return list.find(identity => identity.id === msg.senderIdentityId) || list[0];
}

/** 不是主身份发的 {{user}} 消息：画在左边，名字旁带「我」 */
export function isSecondaryGroupUserMessage(
    session: GroupUserSession | null | undefined,
    msg: Pick<ChatMessage, "role" | "senderIdentityId">,
    all?: UserIdentity[],
): boolean {
    if (msg.role !== "user") return false;
    const list = getGroupUserIdentities(session, all);
    if (list.length < 2) return false;
    const sender = list.find(identity => identity.id === msg.senderIdentityId) || list[0];
    return sender.id !== list[0].id;
}

/** 聊天里换头像用的 key：主身份沿用 "self"，其余身份 self:身份id */
export function groupUserAvatarKey(session: GroupUserSession | null | undefined, identityId: string): string {
    const first = session?.userIdentityIds?.[0];
    return !first || first === identityId ? "self" : `self:${identityId}`;
}

/** 这个身份在群里的昵称（只改显示）。主身份就用原来的「我在群里的昵称」（userNickname），其余身份各存一份 */
export function getGroupUserNickname(
    session: (GroupUserSession & Pick<ChatSession, "userIdentityNicknames" | "userNickname">) | null | undefined,
    identityId: string,
): string {
    const first = session?.userIdentityIds?.[0];
    if (!first || first === identityId) return session?.userNickname?.trim() || "";
    return session?.userIdentityNicknames?.[identityId]?.trim() || "";
}

/** 提示词里给模型的 {{user}} 名字表：双 user 群按消息找身份名，别的群一律 fallback */
export function groupUserNameResolver(
    session: GroupUserSession | null | undefined,
    fallback: string,
    all?: UserIdentity[],
): (msg: Pick<ChatMessage, "senderIdentityId">) => string {
    const list = getGroupUserIdentities(session, all);
    if (list.length < 2) return () => fallback;
    return msg => (list.find(identity => identity.id === msg.senderIdentityId) || list[0]).name || fallback;
}
