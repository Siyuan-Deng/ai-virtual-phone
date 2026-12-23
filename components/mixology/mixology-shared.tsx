"use client";

// 独家特调 · 共享 UI 小件：材料卡 / 种类图标 / 详情字段渲染。
// 酒柜（本地）与酒单/大厅（官网）两边共用，保持一套视觉语言。

import { useEffect, useState, type ReactNode } from "react";
import {
    BookOpen,
    CircleUserRound,
    Cog,
    Feather,
    Filter,
    Flame,
    GlassWater,
    Music4,
    ReceiptText,
    ScrollText,
    Sparkles,
    UserRound, Check, ListChecks, Minus, Plus } from "lucide-react";
import type { MixCharacterCard, MixMaterial, MixMaterialKind } from "@/lib/mixology/types";
import { isMixCardFreeform } from "@/lib/mixology/card-freeform";
import { findMixConnector } from "@/lib/mixology/storage";
import { MIX_KIND_LABELS, MIX_PANEL_DEFAULT_LAYOUT, mixEncoreRenderHtml, mixKindHasCover, mixKindRunsActiveCode, mixPanelLayoutOf, mixPanelLayoutSummary, normalizeMixTags } from "@/lib/mixology/types";
import { applyMixMacros, MIX_DEFAULT_USER_NAME } from "@/lib/mixology/assembler";
import { MixPreviewInline } from "./mixology-preview";
import { MixRichText } from "./rich-text";
import { useMixLongPress } from "./use-long-press";

const KIND_ICONS: Record<MixMaterialKind, typeof UserRound> = {
    character: UserRound,
    persona: CircleUserRound,
    preface: ScrollText,
    base: BookOpen,
    flavor: Feather,
    glass: GlassWater,
    strength: Flame,
    ticket: ReceiptText,
    garnish: Sparkles,
    encore: Music4,
    checklist: ListChecks,
    filter: Filter,
    mechanism: Cog,
};

export function KindGlyph({ kind, size = 26 }: { kind: MixMaterialKind; size?: number }) {
    const Icon = KIND_ICONS[kind];
    return <Icon size={size} strokeWidth={1.6} />;
}

/**
 * 面具配了头像就画圆头像，没配（或图挂了）就是原来的线条图标。
 * avatar 只给面具传：其它种类的 cover 是封面海报，不在这里画。
 */
export function MixKindAvatar({ kind, avatar, size = 26, avatarSize }: { kind: MixMaterialKind; avatar?: string; size?: number; avatarSize: number }) {
    const [broken, setBroken] = useState(false);
    useEffect(() => { setBroken(false); }, [avatar]);
    if (avatar && !broken) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img className="mix-kind-avatar" src={avatar} alt="" style={{ width: avatarSize, height: avatarSize }} onError={() => setBroken(true)} />;
    }
    return <KindGlyph kind={kind} size={size} />;
}

/**
 * 作者小头像：没有头像就用名字首字的圆片。线上详情、酒柜详情、创作者资料入口共用。
 * name 必须传"旁边实际显示的那个名字"（自己没起笔名就是「我」，别人没署名就是「匿名调酒师」），
 * 圆片里的字才不会和名字对不上。
 */
export function AuthorAvatar({ name, avatar, size = 32 }: { name?: string; avatar?: string; size?: number }) {
    const display = (name ?? "").trim() || "我";
    if (avatar) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img className="mix-avatar" src={avatar} alt={display} style={{ width: size, height: size }} />;
    }
    return <span className="mix-avatar-fallback" style={{ width: size, height: size, fontSize: Math.round(size * 0.48) }}>{display.slice(0, 1)}</span>;
}

export function formatMixTime(ts: number): string {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * 卡面上的标签：只占一行，装不下的用省略号收掉——完整标签在详情弹窗里看。
 * 用行内 span 而不是 inline-block，text-overflow 才能在裁到一半的标签上落省略号。
 */
function TagLine({ tags, className }: { tags?: string[]; className: string }) {
    // 规整一遍再渲染：导入的 JSON 里什么都可能有，别让脏数据把卡片渲染搞崩
    const list = normalizeMixTags(tags);
    if (!list.length) return null;
    return (
        <div className={className}>
            {list.map((tag) => (
                <span className="mix-tag" key={tag}>{tag}</span>
            ))}
        </div>
    );
}

/**
 * 详情弹窗里的完整标签：换行摊开，不省略。
 * 不带「标签」小标题——标签自己长得就像标签，再加一行字反而多余。
 */
export function MixTagList({ tags }: { tags?: string[] }) {
    const list = normalizeMixTags(tags);
    if (!list.length) return null;
    return (
        <div className="mix-detail-field">
            <div className="mix-tag-list">
                {list.map((tag) => (
                    <span className="mix-tag" key={tag}>{tag}</span>
                ))}
            </div>
        </div>
    );
}

/** 瀑布卡：本地酒柜与在线酒单共用（stats 行只有在线卡传） */
export function MatCard({
    kind,
    name,
    hook,
    tags,
    cover,
    preview,
    badge,
    author,
    stats,
    selected,
    dimmed,
    onClick,
    onLongPress,
}: {
    kind: MixMaterialKind;
    name: string;
    hook?: string;
    tags?: string[];
    cover?: string;
    /** 没配封面时压在占位纹上的自动封面（材料自己的渲染缩样）；渲染不出内容就露出占位纹 */
    preview?: ReactNode;
    badge?: string;
    author?: string;
    stats?: string;
    /** 多选中：true / false 画出勾选圈，不传就是平常的卡 */
    selected?: boolean;
    /** 多选中选不了的件：压暗，不画勾选圈 */
    dimmed?: boolean;
    onClick: () => void;
    onLongPress?: () => void;
}) {
    const pressProps = useMixLongPress(onLongPress);
    const mark = selected === undefined ? null : (
        <span className="mix-select-mark" aria-hidden="true"><i data-on={selected ? "true" : undefined}>{selected ? <Check size={14} strokeWidth={3} /> : null}</i></span>
    );
    // 封面加载不出来（云端遗留的旧值、桶里的对象没了）就当没有封面：
    // 退回自动缩样或占位图标。不兜这一下的话，卡面会是一块什么都没有的空白。
    const [coverBroken, setCoverBroken] = useState(false);
    useEffect(() => { setCoverBroken(false); }, [cover]);
    const shownCover = cover && !coverBroken ? cover : "";
    // 卡型只看种类，不看有没有配图——否则同一类里配了图的高、没配图的矮，
    // 双列瀑布会参差。视觉类（角色卡/小票/装饰/尾调）一律海报式（缺图时用
    // 同尺寸的占位面），纯文本类（基底/文风/杯型/苦精）一律单列横条。
    // 小票/尾调的静态封面就是渲染缩样（收起状态原样拍的那张）：卡片高度随图走、
    // 不裁不放大，和酒柜实时缩样长一个样。角色卡等配图封面仍走固定比例海报裁满。
    const flowCover = Boolean(shownCover) && (kind === "ticket" || kind === "encore");
    const liveCover = !shownCover && Boolean(preview);
    // 缩样卡（实时缩样 / 渲染缩略图）的封面本身就是要看的内容，作者标签不压在上面，
    // 挪到下面文字区的名字上方；配图海报仍压在图的左上角
    const authorInline = author && (flowCover || liveCover);
    if (mixKindHasCover(kind)) {
        return (
            <div className="mix-mat-card" data-kind={kind} data-poster="true" data-live={liveCover ? "true" : undefined} data-flow={flowCover ? "true" : undefined} data-selected={selected ? "true" : undefined} data-dimmed={dimmed ? "true" : undefined} onClick={onClick} {...pressProps}>
                {shownCover ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="mix-mat-cover" src={shownCover} alt={name} onError={() => setCoverBroken(true)} />
                ) : preview ? (
                    // 自动封面走文档流：卡片高度=缩样实际高度，不垫占位纹（透明缩样底下不透图标）
                    <div className="mix-poster-flow" aria-hidden="true">{preview}</div>
                ) : (
                    <div className="mix-poster-blank"><KindGlyph kind={kind} size={42} /></div>
                )}
                {author && !authorInline ? <div className="mix-poster-author">@{author}</div> : null}
                {badge ? <div className="mix-poster-badge">{badge}</div> : null}
                <div className="mix-poster-veil">
                    {authorInline ? <div className="mix-poster-author" data-inline="true">@{author}</div> : null}
                    <div className="mix-poster-name">{name}</div>
                    {hook ? <div className="mix-poster-hook">{hook}</div> : null}
                    <TagLine tags={tags} className="mix-poster-tags" />
                    {stats ? <div className="mix-poster-stats">{stats}</div> : null}
                </div>
                {mark}
            </div>
        );
    }

    return (
        <div className="mix-mat-row" data-kind={kind} data-selected={selected ? "true" : undefined} data-dimmed={dimmed ? "true" : undefined} onClick={onClick} {...pressProps}>
            <div className="mix-mat-row-glyph"><MixKindAvatar kind={kind} avatar={kind === "persona" ? cover : undefined} size={22} avatarSize={44} /></div>
            <div className="mix-mat-info">
                <div className="mix-mat-name">
                    <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{name}</span>
                    {badge ? <span className="mix-mat-badge">{badge}</span> : null}
                    {/* 带可执行逻辑的种类：点开之前就让人看见 */}
                    {mixKindRunsActiveCode(kind) ? <span className="mix-mat-badge" data-tone="code">含可执行逻辑</span> : null}
                </div>
                {hook ? <div className="mix-mat-hook">{hook}</div> : null}
                <TagLine tags={tags} className="mix-mat-tags" />
                {author || stats ? (
                    <div className="mix-mat-author">{[author ? `@${author}` : null, stats].filter(Boolean).join(" · ")}</div>
                ) : null}
            </div>
            {mark}
        </div>
    );
}

/** 确认弹窗：分享/删除/下架这类不可撤销或对外的操作统一走它 */
export function MixConfirm({
    title,
    body,
    confirmText = "确定",
    tone,
    onConfirm,
    onCancel,
}: {
    title: string;
    body?: ReactNode;
    confirmText?: string;
    tone?: "danger";
    onConfirm: () => void;
    onCancel: () => void;
}) {
    return (
        <div className="mix-confirm-mask" onClick={onCancel}>
            <div className="mix-confirm" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
                <div className="mix-confirm-title">{title}</div>
                {body ? <div className="mix-confirm-body">{body}</div> : null}
                <div className="mix-confirm-actions">
                    <button type="button" className="mix-confirm-btn" onClick={onCancel}>取消</button>
                    <button type="button" className="mix-confirm-btn" data-tone={tone ?? "primary"} onClick={onConfirm}>{confirmText}</button>
                </div>
            </div>
        </div>
    );
}

/**
 * 是否封存：只有「从酒单/大厅拿来的别人的角色卡」需要藏正文。
 * 基底、文风、输出格式这些是技法，互相看得见对社区更好，一律照常展示。
 */
export function isSealedMaterial(material: { kind: string; imported?: boolean }): boolean {
    return Boolean(material.imported) && material.kind === "character";
}

/**
 * 别人的角色卡：设定正文不摊开，只留作者写给读者看的那两栏
 *（与应用市场、游戏大厅同规矩）。
 */
export function SealedNote({ hook, canvas, charName }: { hook?: string; canvas?: string; charName?: string }) {
    if (canvas?.trim()) {
        // 详情页没有对局，{{user}} 没有名字可用，退回默认的「你」
        const filled = applyMixMacros(canvas, charName ?? "", MIX_DEFAULT_USER_NAME, undefined, { escapeHtml: true });
        return <div className="mix-canvas-block"><MixRichText text={filled} /></div>;
    }
    return <DetailField label="简介" value={hook} />;
}

export function DetailField({ label, value, code }: { label: string; value?: string; code?: boolean }) {
    if (!value?.trim()) return null;
    return (
        <div className="mix-detail-field">
            <div className="mix-detail-label">{label}</div>
            <div className="mix-detail-value" data-code={code ? "true" : undefined}>{value}</div>
        </div>
    );
}

export function MaterialDetail({ material }: { material: MixMaterial }) {
    if (material.kind === "character") {
        const card = material as MixCharacterCard;
        return (
            <>
                <DetailField label="简介" value={card.hook} />
                {isMixCardFreeform(card) ? (
                    // 一框式：两段正文各一块，作者自己排的 ## 小节原样展示
                    <>
                        <DetailField label="角色资料" value={card.profileText} />
                        <DetailField label="世界与剧情" value={card.worldText} />
                    </>
                ) : (
                    <>
                        <DetailField label="基础信息" value={card.baseInfo} />
                        <DetailField label="性格" value={card.personality} />
                        <DetailField label="外貌" value={card.appearance} />
                        <DetailField label="背景" value={card.background} />
                        <DetailField label="世界观" value={card.worldview} />
                        <DetailField label="初始认知" value={card.cognition} />
                        <DetailField label="关系与身份" value={card.relations} />
                        <DetailField label="当前剧情" value={card.plot} />
                        <DetailField label="附加设定" value={card.extra} />
                    </>
                )}
                <DetailField label="开场白" value={card.openings.map((o, i) => `${card.openings.length > 1 ? `〔${i + 1}〕` : ""}${o}`).join("\n\n")} />
            </>
        );
    }
    if (material.kind === "persona") {
        return (
            <>
                <DetailField label="简介" value={material.hook} />
                <DetailField label="你的名字" value={material.userName} />
                <DetailField label="用户人设" value={material.content} />
            </>
        );
    }
    if (material.kind === "ticket") {
        return (
            <>
                <DetailField label="简介" value={material.hook} />
                {/* 详情页先看效果再看字段：用作者留的示例数据就地渲染一遍 */}
                <MixPreviewInline
                    label="预览小票"
                    guide={false}
                    target={{ kind: "ticket", html: material.renderHtml, raw: material.previewRaw ?? "" }}
                    disabled={!material.renderHtml?.trim()}
                />
                <DetailField label="输出契约" value={material.contract} />
                <DetailField label="渲染代码" value={material.renderHtml} code />
            </>
        );
    }
    if (material.kind === "garnish") {
        return (
            <>
                <DetailField label="简介" value={material.hook} />
                <MixPreviewInline
                    label="试穿看看"
                    guide={false}
                    target={{ kind: "garnish", css: material.css }}
                    disabled={!material.css?.trim()}
                />
                <DetailField label="外观 CSS" value={material.css} code />
            </>
        );
    }
    if (material.kind === "encore") {
        const encoreHtml = mixEncoreRenderHtml(material);
        return (
            <>
                <DetailField label="简介" value={material.hook} />
                <MixPreviewInline
                    label="跑一下"
                    guide={false}
                    target={{ kind: "encore", html: encoreHtml, raw: material.previewRaw }}
                    disabled={!encoreHtml.trim()}
                />
                <DetailField label="输出契约" value={material.contract} />
                <DetailField label="渲染代码" value={encoreHtml} code />
            </>
        );
    }
    if (material.kind === "filter") {
        return (
            <>
                <DetailField label="简介" value={material.hook} />
                <MixPreviewInline
                    label="试跑规则"
                    guide={false}
                    target={{ kind: "filter", rules: material.rules }}
                    disabled={!material.rules.length}
                />
                <DetailField
                    label={`清洗规则 · ${material.rules.length} 条`}
                    value={material.rules
                        .map((r, i) => `${i + 1}.（${r.mode === "display" ? "仅显示" : "进上下文"}）/${r.find}/ → ${r.replace || "（删除）"}`)
                        .join("\n")}
                    code
                />
            </>
        );
    }
    if (material.kind === "mechanism") {
        const layout = mixPanelLayoutOf(material);
        return (
            <>
                <DetailField label="简介" value={material.hook} />
                {/* 试摆跑在与编辑器同一块假对局舞台上：界面能拖能点，钩子能当场跑一遍 */}
                <MixPreviewInline
                    label="试摆一下"
                    guide={false}
                    target={{
                        kind: "mechanism",
                        name: material.name,
                        html: material.panelHtml ?? "",
                        layout: layout ?? MIX_PANEL_DEFAULT_LAYOUT,
                        script: material.script ?? "",
                        connectors: material.connectors,
                        dialogueButton: material.dialogueButton,
                        trusted: material.trusted,
                    }}
                    disabled={!material.panelHtml?.trim() && !material.script?.trim()}
                />
                {material.trusted ? (
                    <DetailField label="运行方式" value="信任模式：代码直接在对局页面里运行（不进沙盒），能画进正文、能联网、也能碰到本机数据。只在信任作者时装。" />
                ) : null}
                {material.dialogueButton?.icon ? (
                    <DetailField label="对白按钮" value={`${material.dialogueButton.icon}${material.dialogueButton.title ? `　${material.dialogueButton.title}` : ""}（每句对白后面一颗，点击递进界面）`} />
                ) : null}
                {material.connectors?.length ? (
                    <DetailField
                        label="需要的连接器"
                        value={material.connectors.map((name) => `${name}${findMixConnector(name) ? "（本机已配）" : "（本机未配，到酒柜的「连接器」里创建）"}`).join("\n")}
                    />
                ) : null}
                <DetailField label="钩子逻辑" value={material.script} code />
                {layout ? <DetailField label="界面摆放" value={mixPanelLayoutSummary(layout)} /> : null}
                <DetailField label="界面代码" value={material.panelHtml} code />
            </>
        );
    }
    return (
        <>
            <DetailField label="简介" value={material.hook} />
            <DetailField label={`${MIX_KIND_LABELS[material.kind]}内容`} value={material.content} />
        </>
    );
}

/** 借 Float 的弹窗（选 API、左滑打开的编辑页）时套的配色和挂载点 */
export const MIX_API_SKIN = { className: "mix-float-skin", host: ".mixology-app" };

/**
 * 数字输入：− 和 + 一格一格调，中间的数字点了能直接打，边打边存（iPhone 上点别的按钮不一定让输入框失焦，
 * 等失焦才存会丢）。超出范围存的是拉回范围里的数，清空或不是数字先不存；失焦或回车后框里换成存下来的数。
 * decimals：留几位小数（0 = 只收整数）；unit：数字后面的单位。
 */
export function MixNumberStepper({ value, onChange, min, max, step = 1, decimals = 0, label, unit }: {
    value: number;
    onChange: (value: number) => void;
    min: number;
    max: number;
    step?: number;
    decimals?: number;
    label: string;
    unit?: string;
}) {
    // 正在打的字，和它对应存下来的数；null = 没在打字，框里跟着 value 走。
    // 数在别处变了（点了「还原」）对不上，也不再显示打的字
    const [draft, setDraft] = useState<{ text: string; value: number } | null>(null);
    // 0.1 + 0.05 这种尾巴在这里抹掉
    const tidy = (n: number) => Number(n.toFixed(decimals));
    const type = (text: string) => {
        const n = decimals ? Number(text) : Math.floor(Number(text));
        const valid = text.trim() !== "" && Number.isFinite(n);
        const next = valid ? tidy(Math.min(max, Math.max(min, n))) : value;
        setDraft({ text, value: next });
        if (next !== value) onChange(next);
    };
    const bump = (delta: number) => {
        setDraft(null);
        const next = tidy(Math.min(max, Math.max(min, value + delta)));
        if (next !== value) onChange(next);
    };
    // 小数键盘有的地区给逗号，中文输入法给句号，都当小数点
    const clean = (text: string) => decimals
        ? text.replace(/[,，。]/g, ".").replace(/[^0-9.]/g, "").slice(0, 6)
        : text.replace(/[^0-9]/g, "").slice(0, String(max).length);
    return (
        <div className="mix-stepper">
            <button
                type="button"
                className="mix-stepper-btn"
                aria-label={`${label}减少`}
                disabled={value <= min}
                onClick={() => bump(-step)}
            >
                <Minus size={14} />
            </button>
            <input
                type="text"
                inputMode={decimals ? "decimal" : "numeric"}
                pattern={decimals ? undefined : "[0-9]*"}
                className="mix-stepper-input"
                aria-label={label}
                value={draft && draft.value === value ? draft.text : String(value)}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => type(clean(e.target.value))}
                onBlur={() => setDraft(null)}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            />
            <button
                type="button"
                className="mix-stepper-btn"
                aria-label={`${label}增加`}
                disabled={value >= max}
                onClick={() => bump(step)}
            >
                <Plus size={14} />
            </button>
            {unit ? <span className="mix-stepper-unit">{unit}</span> : null}
        </div>
    );
}

export function MixSwitch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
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

/** 设置里的一行：左边名字，右边开关；value 是开关左边的灰字，extra 放开关左边的按钮或数字框 */
export function MixSwitchRow({ label, value, extra, on, onChange }: { label: string; value?: string; extra?: ReactNode; on: boolean; onChange: (on: boolean) => void }) {
    return (
        <div className="mix-api-row mix-app-hall-row">
            <span className="mix-api-row-label">{label}</span>
            {value ? <span className="mix-api-row-value mix-settings-value">{value}</span> : null}
            {extra}
            <MixSwitch label={label} on={on} onChange={onChange} />
        </div>
    );
}
