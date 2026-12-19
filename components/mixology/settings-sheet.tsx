"use client";

// 独家特调 · 设置（吧台 / 对局页右上角齿轮）：独家特调 API（每局的默认接口）、Float 预设要不要带、
// 独立预设参数（温度、长度这些，不动外面的预设）、自动摘要（新对局默认开剧情摘要 + 回传几轮原文）、
// 酒材 / 配方页要不要（自部署用不上那两页，默认关）。
// 开关点了就存，不用保存键。

import { useState, type ReactNode } from "react";
import { ChevronRight, Info, RotateCcw, X } from "lucide-react";
import { AppApiPickerDialog } from "@/components/settings/app-api-picker-dialog";
import { loadApiConfigs, loadBindingConfig } from "@/lib/settings-storage";
import type { GenerationParameterKey } from "@/lib/settings-types";
import { loadMixDefaultApi, resolveMixPreset, saveMixDefaultApi } from "@/lib/mixology/engine";
import { loadMixGenParams, MIX_GEN_PARAM_SPECS, mixGenParamsFromPreset, sameMixGenParams, saveMixGenParams, type MixGenParams } from "@/lib/mixology/gen-params";
import {
    loadMixFloatPresetOn,
    loadMixSummaryDefault,
    loadMixSummaryRounds,
    MIX_SUMMARY_ROUNDS_MAX,
    MIX_SUMMARY_ROUNDS_MIN,
    saveMixFloatPresetOn,
    saveMixSummaryDefault,
    saveMixSummaryRounds,
} from "@/lib/mixology/prefs";
import { loadMixHallEnabled, saveMixHallEnabled } from "@/lib/mixology/app-css";
import { MIX_API_SKIN, MixNumberStepper, MixRoundsStepper } from "./mixology-shared";

function MixSwitch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
    return (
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
    );
}

function SwitchRow({ label, value, extra, on, onChange }: { label: string; value?: string; extra?: ReactNode; on: boolean; onChange: (on: boolean) => void }) {
    return (
        <div className="mix-api-row mix-app-hall-row">
            <span className="mix-api-row-label">{label}</span>
            {value ? <span className="mix-api-row-value mix-settings-value">{value}</span> : null}
            {extra}
            <MixSwitch label={label} on={on} onChange={onChange} />
        </div>
    );
}

/** 一行一个参数：最右的开关开着才发送，开关左边是 − 数字 + */
function GenParamRows({ params, onChange }: { params: MixGenParams; onChange: (next: MixGenParams) => void }) {
    const toggle = (key: GenerationParameterKey) => onChange({
        ...params,
        send: params.send.includes(key) ? params.send.filter((item) => item !== key) : [...params.send, key],
    });
    return (
        <div className="mix-api-row mix-app-hall-row mix-param-box">
            {MIX_GEN_PARAM_SPECS.map((spec) => {
                const on = params.send.includes(spec.key);
                return (
                    <div key={spec.key} className="mix-param-row" data-on={on ? "true" : undefined}>
                        <span className="mix-param-name">{spec.label}</span>
                        {on ? (
                            <MixNumberStepper
                                label={spec.label}
                                value={params.values[spec.key]}
                                min={spec.min}
                                max={spec.max}
                                step={spec.step}
                                decimals={spec.decimals}
                                onChange={(n) => onChange({ ...params, values: { ...params.values, [spec.key]: n } })}
                            />
                        ) : <span className="mix-param-off mix-settings-value">{spec.offText}</span>}
                        <MixSwitch label={`发送 ${spec.label}`} on={on} onChange={() => toggle(spec.key)} />
                    </div>
                );
            })}
        </div>
    );
}

export function MixSettingsSheet({ onClose }: { onClose: () => void }) {
    const [noteOpen, setNoteOpen] = useState(false);
    const [presetOn, setPresetOn] = useState(() => loadMixFloatPresetOn());
    const [summaryOn, setSummaryOn] = useState(() => loadMixSummaryDefault());
    const [summaryRounds, setSummaryRounds] = useState(() => loadMixSummaryRounds());
    const [hallOn, setHallOn] = useState(() => loadMixHallEnabled());
    const [presetName] = useState(() => resolveMixPreset()?.name?.trim() || "");
    const [genParams, setGenParams] = useState(() => loadMixGenParams());
    const [apiPickerOpen, setApiPickerOpen] = useState(false);

    // 每次画都现读：在弹窗里左滑改了名字，关掉弹窗这里就是新名字
    const ownApi = loadMixDefaultApi();
    const apiConfigs = loadApiConfigs();
    const globalApiId = loadBindingConfig().globalDefaults.apiConfigId;
    const globalApi = apiConfigs.find((c) => c.id === globalApiId) ?? apiConfigs[0];
    const globalApiName = globalApi ? globalApi.name || globalApi.provider || "未命名" : "";

    /** 独立参数和外面的 Float 预设不一样了，才有东西可还原 */
    const genParamsChanged = genParams.on && genParams.params !== null
        && !sameMixGenParams(genParams.params, mixGenParamsFromPreset(resolveMixPreset()));

    const updateGenParams = (next: { on: boolean; params: MixGenParams | null }) => {
        setGenParams(next);
        saveMixGenParams(next);
    };

    return (
        <>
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
                            独家特调 API：没单独选 API 的对局都用它，已有的对局也一样；某一局想换，在「修改方案」里选「本局 API」。和设置 → 绑定里的「独家特调 API」是同一格。
                            <br />
                            Float 预设：Float 设置里的全局默认预设。打开后它写的提示词也发给模型，排在方案的提示词前后；关着只用它的温度、长度这些参数。
                            <br />
                            独立预设参数：打开后独家特调用下面这一套参数，不再跟 Float 预设；外面的预设不会变。第一次打开先照抄 Float 预设现在的数，勾了的才发送。关掉开关就跟回 Float 预设，调过的数还留着；点「还原」是连调过的数一起清掉。
                            <br />
                            自动摘要：之后新开的对局一开局就打开剧情摘要，最近这几轮发原文，更早的只发摘要。已有的对局在「修改方案」里各自开关、各自调轮数。
                            <br />
                            酒材和配方页：联机分享用的两页；关掉后这两页和分享、创作者资料的入口一起收起。
                        </div>
                    ) : null}
                    <div className="mix-settings-list">
                        <button type="button" className="mix-api-row mix-settings-api" onClick={() => setApiPickerOpen(true)}>
                            <span className="mix-api-row-label">独家特调 API</span>
                            <span className="mix-api-row-value" data-own={ownApi ? "true" : undefined}>
                                {ownApi ? ownApi.name || ownApi.provider || "未命名" : globalApiName ? `跟随全局 · ${globalApiName}` : "还没有 API"}
                            </span>
                            <ChevronRight size={15} />
                        </button>
                        <SwitchRow
                            label="Float 预设"
                            value={presetName || "没有默认预设"}
                            on={presetOn}
                            onChange={(on) => { setPresetOn(on); saveMixFloatPresetOn(on); }}
                        />
                        <SwitchRow
                            label="独立预设参数"
                            value={genParams.on ? undefined : "跟随 Float 预设"}
                            extra={genParamsChanged ? (
                                <button
                                    type="button"
                                    className="mix-param-reset"
                                    aria-label="还原成跟随 Float 预设"
                                    onClick={() => updateGenParams({ on: false, params: null })}
                                >
                                    <RotateCcw size={12} />还原
                                </button>
                            ) : null}
                            on={genParams.on}
                            onChange={(on) => updateGenParams({ on, params: genParams.params ?? (on ? mixGenParamsFromPreset(resolveMixPreset()) : null) })}
                        />
                        {genParams.on && genParams.params ? (
                            <GenParamRows
                                params={genParams.params}
                                onChange={(params) => updateGenParams({ on: true, params })}
                            />
                        ) : null}
                        <SwitchRow
                            label="自动摘要"
                            on={summaryOn}
                            onChange={(on) => { setSummaryOn(on); saveMixSummaryDefault(on); }}
                        />
                        {/* 自动摘要开着才有：新对局默认回传几轮原文，改完就存 */}
                        {summaryOn ? (
                            <div className="mix-api-row mix-app-hall-row mix-settings-rounds">
                                <span className="mix-api-row-label">回传原文</span>
                                <MixRoundsStepper
                                    label="回传几轮原文"
                                    value={summaryRounds}
                                    min={MIX_SUMMARY_ROUNDS_MIN}
                                    max={MIX_SUMMARY_ROUNDS_MAX}
                                    onChange={(n) => { setSummaryRounds(n); saveMixSummaryRounds(n); }}
                                />
                            </div>
                        ) : null}
                        <SwitchRow
                            label="酒材和配方页"
                            on={hallOn}
                            onChange={(on) => { setHallOn(on); saveMixHallEnabled(on); }}
                        />
                    </div>
                </div>
            </div>
        </div>
        {/* 放在遮罩外面：点弹窗不会冒泡成「点遮罩关掉设置」 */}
        {apiPickerOpen ? (
            <AppApiPickerDialog
                title="独家特调用哪个 API"
                skin={MIX_API_SKIN}
                custom={{
                    selected: ownApi?.id,
                    inheritLabel: globalApiName ? `跟随全局：${globalApiName}` : "跟随全局",
                    onPick: saveMixDefaultApi,
                }}
                onClose={() => setApiPickerOpen(false)}
            />
        ) : null}
        </>
    );
}
