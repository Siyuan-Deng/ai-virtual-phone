"use client";

import { useState } from "react";
import { loadChatContacts } from "@/lib/chat-storage";
import { loadCharacters } from "@/lib/character-storage";
import { loadUserIdentities, resolveUserIdentity } from "@/lib/settings-storage";
import { Character } from "@/lib/character-types";
import { Input } from "@/components/ui/form";
import { ChatFallbackAvatar } from "./chat-fallback-avatar";

type GroupCreateModalProps = {
    onClose: () => void;
    /** userIdentityIds：选了「我的面具」就是双 user 群（按选的顺序，第一个是主身份）；空 = 照旧用绑定的人设 */
    onCreate: (groupName: string, participantIds: string[], isSpectator: boolean, userIdentityIds: string[]) => void;
};

export function GroupCreateModal({ onClose, onCreate }: GroupCreateModalProps) {
    const [step, setStep] = useState<"pick" | "name">("pick");
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    // 选中的面具，按点的先后（第一个是主身份）
    const [selectedIdentityIds, setSelectedIdentityIds] = useState<string[]>([]);
    const [groupName, setGroupName] = useState("");
    const [isSpectator, setIsSpectator] = useState(false);

    const contacts = loadChatContacts();
    const chars = loadCharacters();
    const identities = loadUserIdentities();

    const enriched = contacts
        .map(c => ({ ...c, char: chars.find(ch => ch.id === c.characterId) }))
        .filter(c => c.char) as (typeof contacts[number] & { char: Character })[];

    const toggle = (id: string) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    const toggleIdentity = (id: string) => {
        setSelectedIdentityIds(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
    };

    const selectedChars = [...selectedIds]
        .map(id => chars.find(c => c.id === id))
        .filter(Boolean) as Character[];
    const selectedIdentities = selectedIdentityIds
        .map(id => identities.find(identity => identity.id === id))
        .filter((identity): identity is NonNullable<typeof identity> => Boolean(identity));
    const withIdentities = selectedIdentities.length > 0;

    // 至少一个角色；除了「我」（没选面具时算一个）以外还要有 2 个成员
    const charCount = selectedChars.length;
    const canNext = charCount >= 1 && charCount + Math.max(selectedIdentities.length, 1) - 1 >= 2;
    const pickedAny = charCount + selectedIdentities.length > 0;

    const userName = resolveUserIdentity(undefined, "group_chat")?.name || "我";
    const spectating = isSpectator && !withIdentities;
    const defaultName = spectating
        ? selectedChars.map(c => c.name).join("、")
        : [...selectedChars.map(c => c.name), ...(withIdentities ? selectedIdentities.map(i => i.name) : [userName])].join("、");

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal-dialog" onClick={e => e.stopPropagation()}>
                {step === "pick" ? (
                    <>
                        <span className="modal-header-title">选择群成员</span>
                        {identities.length > 0 && <span className="group-create-section-label">角色</span>}
                        {enriched.length === 0 ? (
                            <span className="menu-desc">暂无联系人，请先添加好友</span>
                        ) : (
                            <div className="chat-contact-list">
                                {enriched.map(c => {
                                    const isSelected = selectedIds.has(c.characterId);
                                    return (
                                        <div
                                            key={c.characterId}
                                            className="chat-contact-item"
                                            onClick={() => toggle(c.characterId)}
                                        >
                                            <div className="chat-contact-avatar" style={isSelected ? { outline: "3px solid var(--c-success)", outlineOffset: "2px" } : undefined}>
                                                {c.char.avatar ? (
                                                    <img src={c.char.avatar} alt="" />
                                                ) : (
                                                    <ChatFallbackAvatar />
                                                )}
                                            </div>
                                            <span className="chat-contact-name">{c.char.name}</span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                        {/* 我的面具：选了就是双 user 群，几个身份一起进群 */}
                        {identities.length > 0 && (
                            <>
                                <span className="group-create-section-label">我的面具</span>
                                <div className="chat-contact-list group-create-identity-list">
                                    {identities.map(identity => {
                                        const isSelected = selectedIdentityIds.includes(identity.id);
                                        return (
                                            <div
                                                key={identity.id}
                                                className="chat-contact-item"
                                                data-identity=""
                                                {...(isSelected ? { "data-selected": "" } : {})}
                                                onClick={() => toggleIdentity(identity.id)}
                                            >
                                                <div className="chat-contact-avatar" style={isSelected ? { outline: "3px solid var(--c-success)", outlineOffset: "2px" } : undefined}>
                                                    {identity.avatarUrl ? (
                                                        <img src={identity.avatarUrl} alt="" />
                                                    ) : (
                                                        <ChatFallbackAvatar />
                                                    )}
                                                </div>
                                                <span className="chat-contact-name">{identity.name}</span>
                                            </div>
                                        );
                                    })}
                                </div>
                            </>
                        )}
                        {canNext && (
                            <button
                                onClick={() => setStep("name")}
                                className="ui-btn ui-btn-success w-full"
                            >
                                {withIdentities ? `下一步（${charCount} 个角色 · ${selectedIdentities.length} 个我）` : `下一步 (${charCount} 人)`}
                            </button>
                        )}
                        {pickedAny && !canNext && (
                            <p className="ts-12 text-[var(--c-icon)] text-center m-0">{charCount === 0 ? "至少选 1 个角色" : "至少选择 2 位成员"}</p>
                        )}
                    </>
                ) : (
                    <>
                        <span className="modal-header-title">群聊名称</span>
                        <div className="w-full">
                            <Input
                                autoFocus
                                value={groupName}
                                onChange={e => setGroupName(e.target.value)}
                                placeholder={defaultName || "请输入群名"}
                                className="ui-input w-full"
                            />
                        </div>
                        <div className="chat-contact-list">
                            {selectedChars.map(c => (
                                <div key={c.id} className="chat-contact-item">
                                    <div className="chat-contact-avatar">
                                        {c.avatar ? (
                                            <img src={c.avatar} alt="" />
                                        ) : (
                                            <ChatFallbackAvatar />
                                        )}
                                    </div>
                                    <span className="chat-contact-name">{c.name}</span>
                                </div>
                            ))}
                            {selectedIdentities.map(identity => (
                                <div key={identity.id} className="chat-contact-item" data-identity="">
                                    <div className="chat-contact-avatar">
                                        {identity.avatarUrl ? (
                                            <img src={identity.avatarUrl} alt="" />
                                        ) : (
                                            <ChatFallbackAvatar />
                                        )}
                                    </div>
                                    <span className="chat-contact-name">{identity.name}</span>
                                </div>
                            ))}
                        </div>
                        {!withIdentities && <label
                            className="flex items-start gap-2 w-full cursor-pointer select-none"
                            onClick={() => setIsSpectator(prev => !prev)}
                        >
                            <input
                                type="checkbox"
                                checked={isSpectator}
                                onChange={() => {}}
                                className="mt-[3px] shrink-0"
                            />
                            <span className="ts-13 text-[var(--c-text)]">
                                围观模式：我不加入群聊
                                <span className="block ts-12 text-[var(--c-icon)]">只围观他们自己聊天，你不能发言，群主是第一位成员</span>
                            </span>
                        </label>}
                        <div className="flex gap-2 w-full">
                            <button
                                onClick={() => setStep("pick")}
                                className="ui-btn ui-btn-ghost flex-1"
                            >
                                返回
                            </button>
                            <button
                                onClick={() => onCreate(groupName.trim() || defaultName, [...selectedIds], spectating, withIdentities ? selectedIdentities.map(i => i.id) : [])}
                                className="ui-btn ui-btn-success flex-1"
                            >
                                创建
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
