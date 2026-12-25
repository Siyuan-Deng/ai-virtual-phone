"use client";

// 音乐设置 → 音乐 API：先列角色，点一个再给 TA 选。
// 改的就是设置 → 绑定 → 角色 → 音乐 → API 那一格，两边永远一致；一起听和 TA 的歌单都用它。

import { useState } from "react";
import { ChevronRight, X } from "lucide-react";
import { AppApiPickerDialog } from "@/components/settings/app-api-picker-dialog";
import { FOLLOW_CHAT_API_LABEL, loadCharacterAppApiId } from "@/lib/app-api-binding";
import { loadCharacters } from "@/lib/character-storage";
import { loadApiConfigs } from "@/lib/settings-storage";

const MUSIC_API_SKIN = { className: "music-float-skin", host: ".music-app" };

export default function MusicApiDialog({ onClose }: { onClose: () => void }) {
    const [characters] = useState(() => loadCharacters());
    const [pickingId, setPickingId] = useState<string | null>(null);
    const picking = characters.find(character => character.id === pickingId);

    // 选完或点叉都回到角色列表，接着给下一个选
    if (picking) {
        return (
            <AppApiPickerDialog
                characterId={picking.id}
                appId="music"
                title={picking.name || "未命名"}
                skin={MUSIC_API_SKIN}
                onClose={() => setPickingId(null)}
            />
        );
    }

    const configs = loadApiConfigs();
    return (
        <div className={`modal-overlay ${MUSIC_API_SKIN.className}`} data-ui="modal" onClick={onClose}>
            <div className="binding-picker-dialog" role="dialog" aria-modal="true" aria-label="音乐 API" onClick={event => event.stopPropagation()}>
                <div className="binding-picker-header">
                    <button type="button" className="binding-picker-icon-btn" onClick={onClose} aria-label="关闭"><X size={17} /></button>
                    <h3 className="binding-picker-title">音乐 API</h3>
                    <span className="binding-picker-header-spacer" />
                </div>
                <div className="binding-picker-body">
                    <div className="binding-sheet-list">
                        {characters.map(character => {
                            const ownId = loadCharacterAppApiId(character.id, "music");
                            const own = ownId ? configs.find(config => config.id === ownId) : undefined;
                            return (
                                <button key={character.id} type="button" className="binding-sheet-option music-api-char" onClick={() => setPickingId(character.id)}>
                                    <span className="music-api-avatar">
                                        {character.avatar ? <img src={character.avatar} alt="" /> : (character.name || "?").slice(0, 1)}
                                    </span>
                                    <span className="binding-sheet-option-text">{character.name || "未命名"}</span>
                                    <span className="binding-sheet-option-meta">
                                        <span>{own ? own.name || own.provider : FOLLOW_CHAT_API_LABEL}</span>
                                        <ChevronRight size={15} />
                                    </span>
                                </button>
                            );
                        })}
                        {characters.length === 0 && <div className="binding-sheet-empty">还没有角色</div>}
                    </div>
                </div>
            </div>
        </div>
    );
}
