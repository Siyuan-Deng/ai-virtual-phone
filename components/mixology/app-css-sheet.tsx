"use client";

// 独家特调 · 界面外观：整个 App 的自定义样式，日间一份 + 每套搭配一份（同音乐/阅读）。
// 酒材 / 配方页的开关挪到了「设置」里（settings-sheet.tsx）。

import { useState } from "react";
import { Info, X } from "lucide-react";
import CSSSchemeBar from "@/components/ui/css-scheme-picker";
import { NightSideTabs, useNightDraft } from "@/components/ui/night-side-tabs";
import { nightSlotKeys } from "@/lib/night-mode";
import { loadMixAppCss, MIX_APP_CSS_SCHEME_TARGET, saveMixAppCss } from "@/lib/mixology/app-css";

export function MixAppCssSheet({ onClose, onToast }: { onClose: () => void; onToast: (message: string) => void }) {
    const [css, setCss] = useState(() => loadMixAppCss());
    const [noteOpen, setNoteOpen] = useState(false);
    const night = useNightDraft(nightSlotKeys.mixology);
    const editing = night.side === "night" ? night.draft : css;
    const setEditing = night.side === "night" ? night.setDraft : setCss;

    const handleSave = () => {
        saveMixAppCss(css);
        night.commit();
        onToast("界面外观已保存。");
        onClose();
    };

    return (
        <div className="mix-sheet-mask" onClick={onClose}>
            <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="mix-sheet-head">
                    <div className="mix-sheet-title mix-sheet-title-row">
                        界面外观
                        <button
                            type="button"
                            className="mix-title-info"
                            data-on={noteOpen ? "true" : undefined}
                            aria-expanded={noteOpen}
                            aria-label="界面外观说明"
                            onClick={() => setNoteOpen((v) => !v)}
                        >
                            <Info size={15} />
                        </button>
                    </div>
                    <button type="button" className="mix-icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
                </div>
                <div className="mix-sheet-body">
                    {noteOpen ? (
                        <div className="mix-struct-note mix-recipe-note">
                            样式作用在整个独家特调里；对局里配方的「外观」会盖过这里。
                        </div>
                    ) : null}
                    <div className="mix-app-css-sides">
                        <NightSideTabs state={night} dayValue={css} hideEditingHint />
                    </div>
                    <textarea
                        className="mix-textarea mix-app-css-input"
                        data-code="true"
                        value={editing}
                        onChange={(e) => setEditing(e.target.value)}
                        placeholder={":root {\n  --mix-bg: #0b0b10;\n  --mix-violet: #8d7bf5;\n}\n.mix-nav { backdrop-filter: blur(12px); }"}
                        spellCheck={false}
                        autoCapitalize="off"
                        autoCorrect="off"
                    />
                    <div className="mix-app-css-actions">
                        <CSSSchemeBar
                            target={MIX_APP_CSS_SCHEME_TARGET}
                            currentCSS={editing}
                            onLoad={setEditing}
                            btnStyle={{
                                border: "1px solid var(--mix-line, rgba(255,255,255,0.07))",
                                background: "rgba(255, 255, 255, 0.04)",
                                color: "var(--mix-text, #f2f0f7)",
                            }}
                            modalVars={{
                                panel: "var(--mix-panel, #15151d)",
                                border: "var(--mix-line, rgba(255,255,255,0.07))",
                                text: "var(--mix-text, #f2f0f7)",
                                textDim: "var(--mix-dim, rgba(242,240,247,0.55))",
                                input: "rgba(255, 255, 255, 0.04)",
                                inputBorder: "var(--mix-line, rgba(255,255,255,0.07))",
                                accent: "var(--mix-violet, #8d7bf5)",
                            }}
                        />
                        <span className="mix-app-css-gap" />
                        <button type="button" className="mix-pill-btn" data-tone="ghost" onClick={() => setEditing("")} disabled={!editing}>清空</button>
                        <button type="button" className="mix-pill-btn" onClick={handleSave}>保存</button>
                    </div>
                </div>
            </div>
        </div>
    );
}
