"use client";

// 独家特调 · 记忆：长期记忆 / 短期记忆那几行（独家特调「设置」和「本局记忆」共用），
// 以及对局里的「本局记忆」弹层——这一局单独改设置、看和改已经总结出来的长期记忆。

import { useEffect, useState, type ReactNode } from "react";
import { Check, ChevronDown, Info, RotateCcw, Save, Trash2, X } from "lucide-react";
import { resolveMixApiConfig } from "@/lib/mixology/engine";
import {
    countMixPendingRounds,
    listMixMemories,
    loadMixMemoryError,
    loadMixSessionMemoryPrompt,
    MIX_MEMORY_EVENT,
    MIX_MEMORY_EVERY_MAX,
    MIX_MEMORY_EVERY_MIN,
    MIX_SHORT_ROUNDS_MAX,
    MIX_SHORT_ROUNDS_MIN,
    mixMemoryLabel,
    mixMemoryRunning,
    mixSessionMemoryOwn,
    patchMixSessionMemoryConfig,
    redoMixMemory,
    resetMixSessionMemoryConfig,
    resolveMixMemoryConfig,
    saveMixSessionMemoryPrompt,
    summarizeMixMemoryNow,
    updateMixMemory,
    type MixMemoryConfig,
} from "@/lib/mixology/memory";
import { loadMixSummaryRounds, MIX_SUMMARY_ROUNDS_MAX, MIX_SUMMARY_ROUNDS_MIN } from "@/lib/mixology/prefs";
import {
    deleteMixMemoryPromptSet,
    listMixMemoryPromptSets,
    loadMixMemoryPrompt,
    MIX_MEMORY_PROMPT_DEFAULTS,
    saveMixMemoryPromptSet,
    type MixMemoryPromptKind,
} from "@/lib/mixology/memory-prompts";
import type { MixSession } from "@/lib/mixology/types";
import { MixConfirm, MixNumberStepper, MixSwitchRow } from "./mixology-shared";

/** 一种记忆一个圆角框：开关那行在上，打开后展开的回传原文、提示词接在同一个框里，中间细线隔开 */
export function MixRowGroup({ children }: { children: ReactNode }) {
    return <div className="mix-api-row mix-app-hall-row mix-row-group">{children}</div>;
}

/** longPrompt：长期记忆打开时接在它下面（同一个框里）的提示词 */
export function MixMemoryRows({ config, onChange, longPrompt }: {
    config: MixMemoryConfig;
    onChange: (patch: Partial<MixMemoryConfig>) => void;
    longPrompt?: ReactNode;
}) {
    return (
        <>
            {/* 数字是多少轮总结一次、下面那行是保留最近几轮：意思都写在 ⓘ 里 */}
            <MixRowGroup>
            <MixSwitchRow
                label="长期记忆"
                extra={config.longOn ? (
                    <MixNumberStepper
                        label="长期记忆多少轮总结一次"
                        unit="轮"
                        value={config.every}
                        min={MIX_MEMORY_EVERY_MIN}
                        max={MIX_MEMORY_EVERY_MAX}
                        onChange={(every) => onChange({ every })}
                    />
                ) : null}
                on={config.longOn}
                onChange={(longOn) => onChange({ longOn })}
            />
            {config.longOn ? longPrompt : null}
            </MixRowGroup>
            <MixSwitchRow
                label="短期记忆"
                value={config.shortOn ? undefined : "不限"}
                extra={config.shortOn ? (
                    <MixNumberStepper
                        label="短期记忆保留几轮"
                        unit="轮"
                        value={config.shortRounds}
                        min={MIX_SHORT_ROUNDS_MIN}
                        max={MIX_SHORT_ROUNDS_MAX}
                        onChange={(shortRounds) => onChange({ shortRounds })}
                    />
                ) : null}
                on={config.shortOn}
                onChange={(shortOn) => onChange({ shortOn })}
            />
        </>
    );
}

/** 修改方案里「本局记忆」那行右边的字 */
export function describeMixMemory(session: MixSession): string {
    const config = resolveMixMemoryConfig(session.id);
    return [
        mixSessionMemoryOwn(session.id) ? "" : "跟随设置",
        config.longOn ? `每 ${config.every} 轮总结` : "",
        config.shortOn ? `短期 ${config.shortRounds} 轮` : "短期不限",
    ].filter(Boolean).join(" · ");
}

export function MixMemorySheet({ session, onSummaryMemory, onHistoryLimit, onOpenSummaries, onToast, onClose }: {
    session: MixSession;
    onSummaryMemory: (on: boolean) => void;
    /** 回传原文几轮；undefined = 不限 */
    onHistoryLimit: (rounds: number | undefined) => void;
    onOpenSummaries: () => void;
    onToast: (text: string) => void;
    onClose: () => void;
}) {
    const [noteOpen, setNoteOpen] = useState(false);
    const [edit, setEdit] = useState<{ id: string; draft: string } | null>(null);
    const [deleting, setDeleting] = useState<string | null>(null);
    // 后台总结完、改了设置都会叫一声，跟着重画
    const [, refresh] = useState(0);
    useEffect(() => {
        const onChange = (event: Event) => {
            if ((event as CustomEvent<{ sessionId?: string }>).detail?.sessionId === session.id) refresh((n) => n + 1);
        };
        window.addEventListener(MIX_MEMORY_EVENT, onChange);
        return () => window.removeEventListener(MIX_MEMORY_EVENT, onChange);
    }, [session.id]);

    const config = resolveMixMemoryConfig(session.id);
    const own = mixSessionMemoryOwn(session.id);
    /** 这一局的提示词卡：没改过显示设置里那段，清空了也跟设置走 */
    const promptCard = (kind: MixMemoryPromptKind) => (
        <MixPromptCard
            kind={kind}
            value={loadMixSessionMemoryPrompt(session.id, kind) ?? loadMixMemoryPrompt(kind)}
            fallback={loadMixMemoryPrompt(kind)}
            placeholder="清空了就跟设置走"
            onChange={(text) => saveMixSessionMemoryPrompt(session.id, kind, text)}
        />
    );
    const entries = listMixMemories(session);
    const pending = countMixPendingRounds(session);
    const runningLabel = mixMemoryRunning(session.id);
    const error = loadMixMemoryError(session.id);

    const run = async (job: () => Promise<unknown>) => {
        try {
            await job();
        } catch (err) {
            onToast(err instanceof Error ? err.message : "没总结成，再试一次。");
        }
    };

    return (
        <>
            <div className="mix-sheet-mask" onClick={onClose}>
                <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                    <div className="mix-sheet-head">
                        <div className="mix-sheet-title mix-sheet-title-row">
                            本局记忆
                            <button
                                type="button"
                                className="mix-title-info"
                                data-on={noteOpen ? "true" : undefined}
                                aria-expanded={noteOpen}
                                aria-label="本局记忆说明"
                                onClick={() => setNoteOpen((v) => !v)}
                            >
                                <Info size={15} />
                            </button>
                            {own ? (
                                <button
                                    type="button"
                                    className="mix-param-reset"
                                    aria-label="还原成跟随独家特调设置"
                                    onClick={() => resetMixSessionMemoryConfig(session.id)}
                                >
                                    <RotateCcw size={12} />还原
                                </button>
                            ) : null}
                        </div>
                        <button type="button" className="mix-icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
                    </div>
                    <div className="mix-sheet-body">
                        {noteOpen ? (
                            <div className="mix-struct-note mix-recipe-note">
                                长期、短期记忆和提示词没改过的跟着独家特调「设置」走，改了哪一项，哪一项就只算这一局的；点「还原」全部跟回去，总结好的记忆不会动。
                                <br />
                                长期记忆：轮数是多少轮总结一次。每满这么多轮，另外请求一次总结成一条，之后每次都发给模型。点一条可以改；回溯到一条记忆的中间，那条会作废，之后重新总结。
                                <br />
                                短期记忆：轮数是最多带最近几轮。再早的轮原文和摘要都不发，只靠长期记忆。要比长期记忆的轮数多，不然中间有几轮会两边都没有。
                                <br />
                                剧情摘要：每轮回复末尾顺手写一段。
                                <br />
                                回传原文：轮数是最近几轮发原文。再早的只发摘要，一直发到短期记忆那么多轮为止。
                                <br />
                                总结提示词：长期记忆、剧情摘要打开时，同一个框里各有一段，写法见设置里的 ⓘ。在这里改只算这一局；存的几套和设置里是同一批。
                            </div>
                        ) : null}
                        <div className="mix-settings-list">
                            <MixMemoryRows config={config} onChange={(patch) => patchMixSessionMemoryConfig(session.id, patch)} longPrompt={promptCard("long")} />
                            <MixRowGroup>
                            <MixSwitchRow
                                label="剧情摘要"
                                extra={<button type="button" className="mix-dock-chip mix-memory-view" onClick={onOpenSummaries}>查看</button>}
                                on={Boolean(session.summaryMemory)}
                                onChange={onSummaryMemory}
                            />
                            {/* 没开剧情摘要时短期记忆就够用；老对局单独设过回传轮数的照样露出来，不然改不了 */}
                            {session.summaryMemory || session.historyLimit ? (
                                <MixSwitchRow
                                    label="回传原文"
                                    value={session.historyLimit ? undefined : "不限"}
                                    extra={session.historyLimit ? (
                                        <MixNumberStepper
                                            label="回传几轮原文"
                                            unit="轮"
                                            value={session.historyLimit}
                                            min={MIX_SUMMARY_ROUNDS_MIN}
                                            max={MIX_SUMMARY_ROUNDS_MAX}
                                            onChange={onHistoryLimit}
                                        />
                                    ) : null}
                                    on={Boolean(session.historyLimit)}
                                    onChange={(on) => onHistoryLimit(on ? loadMixSummaryRounds() : undefined)}
                                />
                            ) : null}
                            {session.summaryMemory ? promptCard("short") : null}
                            </MixRowGroup>
                        </div>
                        {config.longOn || entries.length ? (
                            <>
                                <div className="mix-memory-bar">
                                    <span>
                                        {runningLabel ? `正在总结${runningLabel}…`
                                            : !config.longOn ? "长期记忆关着，下面这些先不发"
                                            : pending ? `还有 ${pending} 轮没总结` : "都总结完了"}
                                    </span>
                                    {config.longOn ? (
                                        <button
                                            type="button"
                                            className="mix-dock-chip"
                                            disabled={Boolean(runningLabel) || !pending}
                                            onClick={() => void run(() => summarizeMixMemoryNow(session.id, resolveMixApiConfig(session)))}
                                        >
                                            现在总结
                                        </button>
                                    ) : null}
                                </div>
                                {error && !runningLabel ? <div className="mix-memory-error">上次没总结成：{error}</div> : null}
                                <div className="mix-summary-list">
                                    {entries.map((entry) => (
                                        <div className="mix-summary-row" key={entry.id}>
                                            <div className="mix-summary-row-head"><span>{mixMemoryLabel(entry)}</span></div>
                                            {edit?.id === entry.id ? (
                                                <>
                                                    <textarea
                                                        className="mix-textarea mix-summary-input mix-memory-input"
                                                        value={edit.draft}
                                                        autoFocus
                                                        onChange={(e) => setEdit({ id: entry.id, draft: e.target.value })}
                                                    />
                                                    <div className="mix-turn-edit-actions mix-memory-actions">
                                                        <button type="button" className="mix-dock-chip" onClick={() => setDeleting(entry.id)}>删除</button>
                                                        <button
                                                            type="button"
                                                            className="mix-dock-chip"
                                                            disabled={Boolean(runningLabel)}
                                                            onClick={() => { setEdit(null); void run(() => redoMixMemory(session.id, entry.id, resolveMixApiConfig(session))); }}
                                                        >
                                                            重新总结
                                                        </button>
                                                        <button type="button" className="mix-dock-chip mix-memory-cancel" onClick={() => setEdit(null)}>取消</button>
                                                        <button
                                                            type="button"
                                                            className="mix-dock-chip"
                                                            data-on="true"
                                                            disabled={!edit.draft.trim()}
                                                            onClick={() => { updateMixMemory(session.id, entry.id, edit.draft); setEdit(null); }}
                                                        >
                                                            保存
                                                        </button>
                                                    </div>
                                                </>
                                            ) : (
                                                <button type="button" className="mix-summary-row-text" onClick={() => setEdit({ id: entry.id, draft: entry.content })}>
                                                    {entry.content}
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </>
                        ) : null}
                    </div>
                </div>
            </div>
            {deleting ? (
                <MixConfirm
                    title="删掉这条长期记忆？"
                    body="删了找不回来，这几轮也不会再自动总结。"
                    confirmText="删除"
                    tone="danger"
                    onCancel={() => setDeleting(null)}
                    onConfirm={() => { updateMixMemory(session.id, deleting, ""); setDeleting(null); setEdit(null); }}
                />
            ) : null}
        </>
    );
}

/**
 * 长期记忆 / 剧情摘要开关下面（同一个框里）的总结提示词：上面一条「总结提示词 [内置 ▾] 🗑 💾」，下面一个大框，边打边存。
 * 下拉选内置的或存过的一套；💾 存成一套（同名覆盖），设置和每一局用的是同一批；🗑 点两下才删。
 * fallback：清空时实际用的那段（设置里是内置的，本局里是设置里的），下拉按它认是哪一套。
 */
export function MixPromptCard({ kind, value, fallback, placeholder, onChange }: {
    kind: MixMemoryPromptKind;
    value: string;
    fallback: string;
    placeholder: string;
    onChange: (text: string) => void;
}) {
    const [sets, setSets] = useState(() => listMixMemoryPromptSets(kind));
    const [naming, setNaming] = useState<string | null>(null);
    const [confirmDelete, setConfirmDelete] = useState(false);
    // 上次选的 / 存的那一套：在它基础上改了再存，名字框直接填它，存了就是更新它
    const [lastName, setLastName] = useState("");
    const builtIn = MIX_MEMORY_PROMPT_DEFAULTS[kind];
    const effective = value.trim() ? value : fallback;
    const matched = effective === builtIn ? "builtin" : sets.find((set) => set.text === effective)?.id ?? "";
    const current = sets.find((set) => set.id === matched);
    const save = () => {
        if (naming === null) return;
        const saved = saveMixMemoryPromptSet(kind, naming, effective);
        setSets(listMixMemoryPromptSets(kind));
        setLastName(saved.name);
        setNaming(null);
    };
    return (
        <div className="mix-prompt-box">
            <div className="mix-prompt-bar">
                {naming === null ? (
                    <>
                        {/* 和上面记忆那行同一个字样式 */}
                        <span className="mix-api-row-label mix-prompt-label">总结提示词</span>
                        {/* 系统自带的箭头贴着右边框，换成自己画的 */}
                        <span className="mix-prompt-select-wrap">
                        <select
                            className="mix-input mix-prompt-select"
                            aria-label="选一套提示词"
                            value={matched}
                            onChange={(e) => {
                                setConfirmDelete(false);
                                const id = e.target.value;
                                const set = sets.find((item) => item.id === id);
                                if (id === "builtin") onChange(builtIn);
                                else if (set) { onChange(set.text); setLastName(set.name); }
                            }}
                        >
                            {matched ? null : <option value="" disabled>改过，没存</option>}
                            <option value="builtin">内置</option>
                            {sets.map((set) => <option key={set.id} value={set.id}>{set.name}</option>)}
                        </select>
                        <ChevronDown size={14} aria-hidden="true" />
                        </span>
                        {current ? (
                            <button
                                type="button"
                                className="mix-icon-btn mix-prompt-btn"
                                data-danger={confirmDelete ? "true" : undefined}
                                aria-label={confirmDelete ? `确认删掉「${current.name}」` : `删掉「${current.name}」这一套`}
                                onClick={() => {
                                    if (!confirmDelete) { setConfirmDelete(true); return; }
                                    deleteMixMemoryPromptSet(current.id);
                                    setSets(listMixMemoryPromptSets(kind));
                                    setConfirmDelete(false);
                                }}
                            >
                                <Trash2 size={15} />
                            </button>
                        ) : null}
                        <button
                            type="button"
                            className="mix-icon-btn mix-prompt-btn"
                            aria-label="存成一套"
                            onClick={() => { setNaming(current?.name ?? (matched === "builtin" ? "" : lastName)); setConfirmDelete(false); }}
                        >
                            <Save size={15} />
                        </button>
                    </>
                ) : (
                    <>
                        <input
                            className="mix-input mix-prompt-name"
                            value={naming}
                            maxLength={30}
                            placeholder="给这套起个名字，同名会覆盖"
                            aria-label="这一套的名字"
                            autoFocus
                            onChange={(e) => setNaming(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") save(); }}
                        />
                        <button type="button" className="mix-icon-btn mix-prompt-btn" aria-label="确认存下" onClick={save}><Check size={15} /></button>
                        <button type="button" className="mix-icon-btn mix-prompt-btn" aria-label="取消" onClick={() => setNaming(null)}><X size={15} /></button>
                    </>
                )}
            </div>
            <textarea
                className="mix-textarea mix-prompt-input"
                aria-label="总结提示词"
                value={value}
                placeholder={placeholder}
                spellCheck={false}
                onChange={(e) => { setConfirmDelete(false); onChange(e.target.value); }}
            />
        </div>
    );
}

