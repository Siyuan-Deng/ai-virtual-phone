"use client";

// 独家特调 · 设置（吧台 / 对局页右上角齿轮）：Float 预设要不要带、新对局默认开不开剧情摘要、
// 酒材 / 配方页要不要（自部署用不上那两页，默认关）。
// 开关点了就存，不用保存键。

import { useState } from "react";
import { Info, X } from "lucide-react";
import { resolveMixPreset } from "@/lib/mixology/engine";
import { loadMixFloatPresetOn, loadMixSummaryDefault, saveMixFloatPresetOn, saveMixSummaryDefault } from "@/lib/mixology/prefs";
import { loadMixHallEnabled, saveMixHallEnabled } from "@/lib/mixology/app-css";

function SwitchRow({ label, value, on, onChange }: { label: string; value?: string; on: boolean; onChange: (on: boolean) => void }) {
    return (
        <div className="mix-api-row mix-app-hall-row">
            <span className="mix-api-row-label">{label}</span>
            {value ? <span className="mix-api-row-value mix-settings-value">{value}</span> : null}
            <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={label}
                className="mix-switch"
                data-on={on ? "true" : undefined}
                onClick={() => onChange(!on)}
            >
                <span />
            </button>
        </div>
    );
}

export function MixSettingsSheet({ onClose }: { onClose: () => void }) {
    const [noteOpen, setNoteOpen] = useState(false);
    const [presetOn, setPresetOn] = useState(() => loadMixFloatPresetOn());
    const [summaryOn, setSummaryOn] = useState(() => loadMixSummaryDefault());
    const [hallOn, setHallOn] = useState(() => loadMixHallEnabled());
    const [presetName] = useState(() => resolveMixPreset()?.name?.trim() || "");

    return (
        <div className="mix-sheet-mask" onClick={onClose}>
            <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="mix-sheet-head">
                    <div className="mix-sheet-title mix-sheet-title-row">
                        设置
                        <button
                            type="button"
                            className="mix-title-info"
                            data-on={noteOpen ? "true" : undefined}
                            aria-expanded={noteOpen}
                            aria-label="设置说明"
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
                            Float 预设：Float 设置里的全局默认预设。打开后它写的提示词也发给模型，排在方案的提示词前后；关着只用它的温度、长度这些参数。
                            <br />
                            剧情摘要：只管之后新开的对局，已有的对局在「修改方案」里各自开关。
                            <br />
                            酒材和配方页：联机分享用的两页；关掉后这两页和分享、创作者资料的入口一起收起。
                        </div>
                    ) : null}
                    <div className="mix-settings-list">
                        <SwitchRow
                            label="Float 预设"
                            value={presetName || "没有默认预设"}
                            on={presetOn}
                            onChange={(on) => { setPresetOn(on); saveMixFloatPresetOn(on); }}
                        />
                        <SwitchRow
                            label="新对局默认开剧情摘要"
                            on={summaryOn}
                            onChange={(on) => { setSummaryOn(on); saveMixSummaryDefault(on); }}
                        />
                        <SwitchRow
                            label="酒材和配方页"
                            on={hallOn}
                            onChange={(on) => { setHallOn(on); saveMixHallEnabled(on); }}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
}
