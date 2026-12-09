// 选人设时显示的名字：好几个面具同名时分得清是哪个。
// 只给界面用，不进提示词（提示词里人设的字段是一个个列出来的，备注不在里面）。

import type { UserIdentity } from "@/components/settings/user-identity";

type IdentityLike = Pick<UserIdentity, "id" | "name"> & Partial<Pick<UserIdentity, "note" | "occupation" | "bio">>;

const HINT_MAX = 12;

function shorten(text: string): string {
    return text.length > HINT_MAX ? `${text.slice(0, HINT_MAX)}…` : text;
}

/**
 * 名字和括号里那部分分开给，界面上括号那部分用浅灰色：
 * 有备注就是备注；没备注但和别的人设同名，拿职业（没有就拿简介开头）；都没有就按顺序标「2」「3」；
 * 名字独一份又没备注：没有括号。
 */
export function userIdentityLabelParts(identity: IdentityLike, all: readonly IdentityLike[]): { name: string; hint: string | null } {
    const name = identity.name?.trim() || "未命名身份";
    const note = identity.note?.trim();
    if (note) return { name, hint: note };
    const sameName = all.filter((item) => (item.name?.trim() || "未命名身份") === name);
    if (sameName.length < 2) return { name, hint: null };
    const hint = identity.occupation?.trim() || identity.bio?.trim().split(/\n/)[0]?.trim();
    if (hint) return { name, hint: shorten(hint) };
    return { name, hint: String(sameName.findIndex((item) => item.id === identity.id) + 1) };
}

/** 只能放纯文字的地方（下拉框选项、卡片上显示当前选的）：「名字（备注）」 */
export function userIdentityLabel(identity: IdentityLike, all: readonly IdentityLike[]): string {
    const { name, hint } = userIdentityLabelParts(identity, all);
    return hint ? `${name}（${hint}）` : name;
}
