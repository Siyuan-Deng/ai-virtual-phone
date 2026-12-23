"use client";

// 独家特调 · 多选导出的最后一步：作者写谁、文件叫什么、里面有哪几件，确认了再落盘。
// 作者存进创作者资料（笔名），之后单件导出、配方导出也写它。

import { useState } from "react";
import { X } from "lucide-react";
import { exportMixMaterials } from "@/lib/mixology/transfer";
import { saveMixProfile, type MixProfile } from "@/lib/mixology/storage";
import { MIX_KIND_LABELS, MIX_SLOT_ORDER, type MixMaterial } from "@/lib/mixology/types";

export function MixExportSheet({ materials, suggestedName, profile, onProfile, onClose, onToast }: {
    materials: MixMaterial[];
    /** 默认文件名：导出整个文件夹时是文件夹名，不传就用「第一件 等 N 件」 */
    suggestedName?: string;
    profile: MixProfile;
    onProfile: (profile: MixProfile) => void;
    onClose: () => void;
    onToast: (text: string) => void;
}) {
    const [author, setAuthor] = useState(profile.name ?? "");
    const defaultName = suggestedName || (materials.length > 1 ? `${materials[0]?.name ?? "材料"} 等 ${materials.length} 件` : materials[0]?.name ?? "材料");
    const [fileName, setFileName] = useState(defaultName);
    const [busy, setBusy] = useState(false);

    const handleExport = async () => {
        if (busy) return;
        setBusy(true);
        try {
            const name = author.trim() || undefined;
            if (name !== profile.name) {
                const next: MixProfile = { ...profile, name };
                saveMixProfile(next);
                onProfile(next);
            }
            await exportMixMaterials(materials, fileName.trim() || defaultName);
            // iOS 上点掉分享面板和存好了分不出来：只关弹层，选好的留着，还能再导一次
            onClose();
            onToast(`${materials.length} 件材料已打包成一个文件。`);
        } catch (error) {
            onToast(error instanceof Error ? error.message : "导出失败");
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="mix-sheet-mask" onClick={onClose}>
            <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="mix-sheet-head">
                    <div className="mix-sheet-title">导出 {materials.length} 件</div>
                    <button type="button" className="mix-icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
                </div>
                <div className="mix-sheet-body">
                    <label className="mix-form-label" style={{ marginTop: 4 }}>作者</label>
                    <input
                        className="mix-input"
                        value={author}
                        onChange={(e) => setAuthor(e.target.value)}
                        placeholder="别人导入后看到的名字，留空就不写"
                        maxLength={24}
                        aria-label="作者"
                    />
                    <label className="mix-form-label">文件名</label>
                    <input
                        className="mix-input"
                        value={fileName}
                        onChange={(e) => setFileName(e.target.value)}
                        placeholder={defaultName}
                        maxLength={60}
                        aria-label="文件名"
                    />
                    <label className="mix-form-label">里面有</label>
                    <div className="mix-export-list">
                        {MIX_SLOT_ORDER.filter((kind) => materials.some((m) => m.kind === kind)).map((kind) => (
                            <div className="mix-export-kind" key={kind}>
                                <b>{MIX_KIND_LABELS[kind]}</b>
                                <span>
                                    {/* 别人写的件留着原作者，不会改成上面填的名字 */}
                                    {materials.filter((m) => m.kind === kind)
                                        .map((m) => (m.author && m.author !== profile.name ? `${m.name}（@${m.author}）` : m.name))
                                        .join("、")}
                                </span>
                            </div>
                        ))}
                    </div>
                    <div className="mix-form-footer">
                        <button type="button" className="mix-ghost-btn" onClick={onClose}>取消</button>
                        <button type="button" className="mix-brew-btn" disabled={busy} onClick={() => { void handleExport(); }}>导出</button>
                    </div>
                </div>
            </div>
        </div>
    );
}
