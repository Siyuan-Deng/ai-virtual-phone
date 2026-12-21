"use client";

// 独家特调 · 设置（吧台 / 对局页右上角齿轮）：独家特调 API（每局的默认接口）、Float 预设要不要带、
// 独立预设参数（温度、长度这些，不动外面的预设）、长期记忆 / 短期记忆、自动摘要（新对局默认开剧情摘要 + 回传几轮原文）、
// 酒材 / 配方页要不要（自部署用不上那两页，默认关）。
// 开关点了就存，不用保存键。

import { useState } from "react";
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
import { loadMixMemoryConfig, saveMixMemoryConfig } from "@/lib/mixology/memory";
import { loadMixMemoryPrompt, MIX_MEMORY_PROMPT_DEFAULTS, saveMixMemoryPrompt, type MixMemoryPromptKind } from "@/lib/mixology/memory-prompts";
import { MixMemoryRows, MixPromptCard, MixRowGroup } from "./memory-sheet";
import { MIX_API_SKIN, MixNumberStepper, MixSwitch, MixSwitchRow } from "./mixology-shared";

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
    const [memory, setMemory] = useState(() => loadMixMemoryConfig());
    const [hallOn, setHallOn] = useState(() => loadMixHallEnabled());
    const [presetName] = useState(() => resolveMixPreset()?.name?.trim() || "");
    const [genParams, setGenParams] = useState(() => loadMixGenParams());
    const [apiPickerOpen, setApiPickerOpen] = useState(false);
    const [prompts, setPrompts] = useState(() => ({ long: loadMixMemoryPrompt("long"), short: loadMixMemoryPrompt("short") }));
    /** 设置里的提示词卡：所有对局默认用这一份，清空就用内置的 */
    const promptCard = (kind: MixMemoryPromptKind) => (
        <MixPromptCard
            kind={kind}
            value={prompts[kind]}
            fallback={MIX_MEMORY_PROMPT_DEFAULTS[kind]}
            placeholder="清空了就用内置的"
            onChange={(text) => { setPrompts((prev) => ({ ...prev, [kind]: text })); saveMixMemoryPrompt(kind, text); }}
        />
    );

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
                            独立预设参数：打开后独家特调用下面这一套参数，不再跟 Float 预设；外面的预设不会变。第一次打开先照抄 Float 预设现在的数，开着的才发送。关掉开关就跟回 Float 预设，调过的数还留着；点「还原」是连调过的数一起清掉。
                            <br />
                            长期记忆：轮数是多少轮总结一次。每满这么多轮，另外请求一次，把它们总结成一条，之后每次都发给模型。用的是那一局的 API；最后一轮可能还会重说，要等下一轮回来才算进去。
                            <br />
                            短期记忆：轮数是最多带最近几轮。再早的轮原文和摘要都不发，只靠长期记忆；关着就是不限。要比长期记忆的轮数多，不然中间有几轮会两边都没有。
                            <br />
                            长期、短期记忆没单独改过的对局都跟着这里走；某一局想不一样，在「修改方案」里点「本局记忆」。
                            <br />
                            自动摘要：轮数是回传原文几轮。打开后，之后新开的对局一开局就打开剧情摘要（每轮回复末尾顺手写一段），最近这几轮发原文，再早的只发摘要，一直发到短期记忆那么多轮为止。已有的对局在「本局记忆」里各自开关、各自调轮数。
                            <br />
                            总结提示词：长期记忆、自动摘要打开时，同一个框里各有一段，所有对局默认都用它；某一局想不一样，在「本局记忆」里改。下拉里选「内置」或者存过的一套，💾 存成一套（同名会覆盖），存的几套在这里和每一局都能用；清空就用内置的。
                            <br />
                            长期记忆的总结提示词：每满几轮另外请求总结时发的那段。{"{{char}}"} 是角色名，{"{{user}}"} 是你在那一局的名字，{"{{range}}"} 是第几轮到第几轮，{"{{events}}"} 是那几轮的剧情；没写 {"{{events}}"} 的话，剧情接在最后。
                            <br />
                            自动摘要的总结提示词：开了剧情摘要的对局每轮都带上这段，让模型在回复末尾写一段摘要。摘要要包在 {"<summary></summary>"} 里，不然认不出来。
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
                        <MixSwitchRow
                            label="Float 预设"
                            value={presetName || "没有默认预设"}
                            on={presetOn}
                            onChange={(on) => { setPresetOn(on); saveMixFloatPresetOn(on); }}
                        />
                        {/* 独立预设参数和打开后的参数在同一个框里 */}
                        <MixRowGroup>
                        <MixSwitchRow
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
                        </MixRowGroup>
                        <MixMemoryRows
                            config={memory}
                            onChange={(patch) => { const next = { ...memory, ...patch }; setMemory(next); saveMixMemoryConfig(next); }}
                            longPrompt={promptCard("long")}
                        />
                        <MixRowGroup>
                        {/* 数字是回传原文几轮（新对局默认），和开关同一行；意思写在 ⓘ 里 */}
                        <MixSwitchRow
                            label="自动摘要"
                            extra={summaryOn ? (
                                <MixNumberStepper
                                    label="自动摘要回传几轮原文"
                                    unit="轮"
                                    value={summaryRounds}
                                    min={MIX_SUMMARY_ROUNDS_MIN}
                                    max={MIX_SUMMARY_ROUNDS_MAX}
                                    onChange={(n) => { setSummaryRounds(n); saveMixSummaryRounds(n); }}
                                />
                            ) : null}
                            on={summaryOn}
                            onChange={(on) => { setSummaryOn(on); saveMixSummaryDefault(on); }}
                        />
                        {summaryOn ? promptCard("short") : null}
                        </MixRowGroup>
                        <MixSwitchRow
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
