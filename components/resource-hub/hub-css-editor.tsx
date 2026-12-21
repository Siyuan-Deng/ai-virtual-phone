"use client";

// 资源集市自己的 CSS 编辑框（存在哪见 lib/resource-hub-css）。
// 弹窗画在 .rh-root 里面，沿用集市的复古窗口样式。

import { useState } from "react";
import { X } from "lucide-react";
import { kvRemove, kvSet } from "@/lib/kv-db";
import { nightSlotKeys } from "@/lib/night-mode";
import { NightSideTabs, useNightDraft } from "@/components/ui/night-side-tabs";
import CSSSchemeBar from "@/components/ui/css-scheme-picker";
import { loadResourceHubCss, RESOURCE_HUB_CSS_KEY, RESOURCE_HUB_CSS_SCHEME_TARGET } from "@/lib/resource-hub-css";

const win98Btn: React.CSSProperties = {
    width: 32,
    height: 28,
    borderRadius: 0,
    border: "2px solid",
    borderColor: "#ffffff #404040 #404040 #ffffff",
    background: "#c0c0c0",
    color: "#000000",
};

const win98Modal = {
    panel: "#c0c0c0",
    border: "#808080",
    text: "#000000",
    textDim: "#404040",
    input: "#ffffff",
    inputBorder: "#808080",
    accent: "#000080",
};

export function ResourceHubCssEditor({ onClose, onSave }: { onClose: () => void; onSave: (css: string) => void }) {
    const [css, setCss] = useState(loadResourceHubCss);
    const night = useNightDraft(nightSlotKeys.resourceHub);
    const editing = night.side === "night" ? night.draft : css;
    const setEditing = night.side === "night" ? night.setDraft : setCss;

    const handleSave = () => {
        const trimmed = css.trim();
        if (trimmed) kvSet(RESOURCE_HUB_CSS_KEY, trimmed);
        else kvRemove(RESOURCE_HUB_CSS_KEY);
        night.commit();
        onSave(trimmed);
        onClose();
    };

    return (
        <div className="rh-dialog-overlay" onClick={onClose}>
            <div className="rh-dialog rh-css-editor" onClick={e => e.stopPropagation()}>
                <div className="rh-titlebar">
                    <span className="rh-titlebar-text">集市样式</span>
                    <span className="rh-titlebar-controls">
                        <button className="rh-tb-btn" aria-label="关闭" onClick={onClose}><X size={15} strokeWidth={2.75} /></button>
                    </span>
                </div>
                <div className="rh-dialog-body rh-form">
                    <NightSideTabs state={night} dayValue={css} />
                    <textarea
                        className="rh-input rh-css-input"
                        value={editing}
                        onChange={e => setEditing(e.target.value)}
                        placeholder={"/* 在此输入自定义 CSS，只改资源集市 */\n.rh-root { background: #3a6ea5; }"}
                        spellCheck={false}
                        autoCapitalize="off"
                        autoCorrect="off"
                    />
                    <div className="rh-css-tools">
                        <CSSSchemeBar
                            target={RESOURCE_HUB_CSS_SCHEME_TARGET}
                            currentCSS={editing}
                            onLoad={setEditing}
                            btnStyle={win98Btn}
                            modalVars={win98Modal}
                        />
                        <button className="rh-btn rh-css-clear" disabled={!editing} onClick={() => setEditing("")}>清空</button>
                    </div>
                </div>
                <div className="rh-dialog-footer">
                    <button className="rh-btn" onClick={onClose}>取消</button>
                    <button className="rh-btn rh-btn-primary" onClick={handleSave}>保存</button>
                </div>
            </div>
        </div>
    );
}
