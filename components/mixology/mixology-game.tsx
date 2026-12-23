"use client";

// 独家特调 · 对局画面：角色封面打底 + 三段蒙版，AI 正文无气泡全宽、
// 玩家右侧气泡、小票全宽卡；全程无任何标签徽章，保沉浸。
// 装饰材料的 CSS 以 <style> 注入本画面容器（认 .mix-* 官方语义类）。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Copy, History, ImagePlus, Info, MoreHorizontal, Pencil, Plus, RotateCcw, Send, Square, SquareTerminal, Sun, Trash2, WandSparkles, X, Zap } from "lucide-react";
import { addMixInstruction, clearMixTurns, continueMix, deleteMixInstruction, loadMixDefaultApi, resolveMixApiConfig, editMixTurn, generateMixOpening, generateMixReply, isMixGeneratedOpeningOnly, canReplayMixFrom, mixShortTerm, MIX_STORE_SNAPSHOT_TURNS, mixTurnRawText, recordMixPanelStore, refreshMixOpening, regenerateMixTail, rerollMixReply, rerunMixFilters, runMixEditSync, runMixSessionEnd, setMixTurnSummary, stopMixKeepingPartial, truncateMixAfterTurn } from "@/lib/mixology/engine";
import { MIX_MEMORY_EVENT, mixSessionMemoryOwn, resolveMixMemoryConfig } from "@/lib/mixology/memory";
import { loadMixQuickInstructions, saveMixQuickInstructions } from "@/lib/mixology/prefs";
import { extractMixSummary, listMixSummaryRows, stripMixSummary, stripMixSummaryStreaming } from "@/lib/mixology/summary";
import { findMixConnector, getMixMaterial, getMixSession, isMixBuiltinId, listMixPickables, loadMixSessionBg, MIX_CABINET_UPDATED_EVENT, patchMixSessionMeta, resolveMixRecipeMaterials, saveMixMaterial, saveMixSession, saveMixSessionBg } from "@/lib/mixology/storage";
import { groupByMixFolder, loadMixFolderPlaces, loadMixFolders, moveToMixFolder } from "@/lib/mixology/folders";
import { loadApiConfigs } from "@/lib/settings-storage";
import { AppApiPickerDialog } from "@/components/settings/app-api-picker-dialog";
import { applyMixMacros, MIX_DEFAULT_USER_NAME } from "@/lib/mixology/assembler";
import { buildMixConditionContext, pickActiveMixMaterials } from "@/lib/mixology/state";
import { scopeMixCss } from "@/lib/mixology/css-scope";
import { MIX_KIND_LABELS, MIX_OPENING_GENERATE, MIX_SLOT_ORDER, mixEncoreRenderHtml, mixEntryFor, mixPanelLayoutOf, mixPanelSlotOf, mixSlotEntries, mixTurnEncoreBlocks, mixTurnTicketBlocks, type MixCharacterCard, type MixFilterRule, type MixMaterial, type MixMaterialKind, type MixMechanismMaterial, type MixPanelLayout, type MixSession, type MixSlotEntry, type MixState, type MixTicketMaterial, type MixTurn, type MixDialogueButton } from "@/lib/mixology/types";
import { applyMixFilterRules, mixInsertMark, mixStreamText, placeMixBlocks } from "@/lib/mixology/prose";
import { splitMixThinkStreaming } from "@/lib/mixology/think";
import { describeMixFailure } from "@/lib/mixology/failure";
import { MixProseView } from "./prose-view";
import { MixRichText } from "./rich-text";
import { MixFolderRow } from "./folders";
import { describeMixMemory, MixMemorySheet } from "./memory-sheet";
import { KindGlyph, MIX_API_SKIN, MixConfirm, MixKindAvatar } from "./mixology-shared";
import { MixTicketFrame } from "./ticket-frame";
import { audioToBlob, MixMechanismInline, MixMechanismPanel, sendMixDialogue } from "./mechanism-panel";
import { MixTrustedSlot } from "./trusted-slot";
import { disposeMixTrusted, disposeMixTrustedForMaterial, ensureMixTrusted, sendMixTrustedDialogue, type MixTrustedHost } from "@/lib/mixology/trusted-runtime";
import { normalizeMixConnectorParams, runMixConnector, takeMixConnectorQuota } from "@/lib/mixology/connectors";
import { playMixAudio, primeMixAudio, stopMixAudio } from "@/lib/mixology/audio-player";

import type { MixProseDialogue } from "./prose-view";
import { MixSlotEditor } from "./slot-editor";
import { StoryRoundJump } from "@/components/story/story-round-jump";
import { MixGuideToggle, MixMaterialEditor, readCoverFile } from "./mixology-editor";
import { disposeMixSandboxesForMaterial } from "@/lib/mixology/mechanism-runtime";

/** 当前真正挂着的对局：严格模式的重复挂载靠它区分「真退出」与「假卸载」 */
const liveMixGames = new Set<string>();

type GameProps = {
    sessionId: string;
    onBack: () => void;
    onToast: (message: string) => void;
};

/** 一轮里要渲染的一块（状态栏/小剧场）：皮 + 这一轮的原文 */
type TurnFrame = { key: string; html: string; raw: string; kind: "ticket" | "encore" };
/** 一轮的块分三组：正文前、正文中间（next 是紧跟其后的那句正文开头，用来找落点）、正文后 */
type TurnFrames = { before: TurnFrame[]; inside: { frame: TurnFrame; next: string }[]; after: TurnFrame[] };

/**
 * 旧轮次懒加载：进对局只渲染最近这么多条（一条 = 一句用户发言或一轮 AI 回复），
 * 更早的收起来，顶上一颗「查看更早」按钮按批展开。
 * 每轮 AI 回复的状态栏/小剧场都是带脚本的沙盒 iframe，几十轮全挂着是手机上内存超限闪退的主因。
 */
const MIX_INITIAL_TURNS = 12;
const MIX_LOAD_MORE_TURNS = 12;
/** 回溯把轮次砍短后至少还露着几条（不足就把收起数往回让） */
const MIX_MIN_VISIBLE_TURNS = 4;

/** 思维链里模型爱写的 **小标题**：加粗显示，其余原样 */
/** 输入框跟着内容长高：一行起，长到 max-height 为止，再多就在框里滚 */
function fitMixTextarea(el: HTMLTextAreaElement) {
    el.style.height = "auto";
    const cs = getComputedStyle(el);
    const want = cs.boxSizing === "border-box"
        ? el.scrollHeight + el.offsetHeight - el.clientHeight
        : el.scrollHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const max = parseFloat(cs.maxHeight);
    const capped = Number.isFinite(max) && want > max;
    el.style.height = `${capped ? max : want}px`;
    el.style.overflowY = capped ? "auto" : "hidden";
}

function renderThinkText(text: string): ReactNode[] {
    return text.split(/\*\*([^*\n]+?)\*\*/g).map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part));
}

/**
 * 思维链折叠条：默认收着，点开看全文。标签文字由美化决定——在 .mix-game 上写
 * --mix-think-label: "……"，没写就是「思维链」。live = 模型还在想（流式途中）。
 * 每条回复（开场白除外）都画一颗；这轮没有思维链的标 data-empty，默认样式藏掉，
 * 美化想让它一直在，写 .mix-think[data-empty] { display: block; } 就行，点开是空的
 */
function ThinkFold({ text, live }: { text: string; live?: boolean }) {
    return (
        <details className="mix-think" data-live={live ? "true" : undefined} data-empty={text ? undefined : "true"}>
            <summary aria-label="思维链"><span className="mix-think-label" /></summary>
            <div className="mix-think-body">{text ? renderThinkText(text) : null}</div>
        </details>
    );
}

/** 一块状态栏 / 小剧场：外层类名照旧分两种，美化写的选择器不受影响 */
function TurnBlock({ frame, state }: { frame: TurnFrame; state?: MixState }) {
    return (
        <div className={frame.kind === "ticket" ? "mix-ticket-wrap" : "mix-encore-turn"}>
            <MixTicketFrame html={frame.html} raw={frame.raw} state={state} />
        </div>
    );
}

function AssistantTurn({ turn, frames, filterRules, state, dialogue, opening }: { turn: MixTurn; frames: TurnFrames; filterRules?: MixFilterRule[]; state?: MixState; dialogue?: MixProseDialogue; opening?: boolean }) {
    // 展示顺序跟模型的原文走：写在正文前的块画在正文前、写在正文后的画在正文后，
    // 同一侧按原文先后（状态栏和小剧场混排）；各块各自的皮各渲染各的
    // 写在正文中间的块（比如小剧场后面还跟着正则画出来的状态栏）：在正文里找到紧跟它的那句，
    // 前面插一行记号，正文渲染时就地画；找不到的退回正文后面
    let text = turn.text;
    const inserted: TurnFrame[] = [];
    const unplaced: TurnFrame[] = [];
    let from = 0;
    for (const { frame, next } of frames.inside) {
        const at = text.indexOf(next, from);
        if (at < 0) {
            unplaced.push(frame);
            continue;
        }
        const mark = `\n\n${mixInsertMark(inserted.length)}\n\n`;
        text = text.slice(0, at) + mark + text.slice(at);
        inserted.push(frame);
        from = at + mark.length;
    }
    // 滤网「仅显示」模式在这里生效：存储不动，渲染前替换，历史消息也即时生效
    const filtered = applyMixFilterRules(text, filterRules, "display");
    // 剧情摘要：滤网没把它画进状态栏的话，从正文里拿出来，在这一轮末尾画成折叠条
    const hasSummary = filtered.includes("<summary>");
    const summary = hasSummary ? extractMixSummary(filtered) : "";
    const shownText = hasSummary ? stripMixSummary(filtered) : filtered;
    return (
        <>
            {turn.think || !opening ? <ThinkFold text={turn.think ?? ""} /> : null}
            {frames.before.map((frame) => <TurnBlock frame={frame} state={state} key={frame.key} />)}
            {shownText ? (
                <MixProseView
                    text={shownText}
                    dialogue={dialogue}
                    inserts={inserted.length ? inserted.map((frame) => <TurnBlock frame={frame} state={state} key={frame.key} />) : undefined}
                />
            ) : null}
            {[...unplaced, ...frames.after].map((frame) => <TurnBlock frame={frame} state={state} key={frame.key} />)}
            {summary ? (
                <details className="mix-summary-fold">
                    <summary>剧情摘要</summary>
                    <div className="mix-summary-fold-body">{summary}</div>
                </details>
            ) : null}
        </>
    );
}

type TurnMenuItem = { key: string; label: string; icon: ReactNode; danger?: boolean; onSelect: () => void };

/** 长按多久算长按（毫秒）、手指挪出多远就当是在滑、不算长按（像素） */
const LONG_PRESS_MS = 460;
const LONG_PRESS_SLOP = 10;

/**
 * 长按消息弹出的操作菜单：贴着按下的那一点，上方放得下就在手指上方，放不下就在下方。
 * 坐标是相对对局画面（.mix-game）的。点菜单外面任意处收起。
 */
function TurnMenu({ at, items, onClose }: { at: { x: number; y: number }; items: TurnMenuItem[]; onClose: () => void }) {
    const menuRef = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
    // 长按松手、安卓长按自带的右键事件都可能落在刚铺上的遮罩上：只认在遮罩上新按下去的那一下
    const downOnMaskRef = useRef(false);
    useLayoutEffect(() => {
        const menu = menuRef.current;
        const mask = menu?.parentElement;
        if (!menu || !mask) return;
        const width = mask.clientWidth;
        const height = mask.clientHeight;
        const w = menu.offsetWidth;
        const h = menu.offsetHeight;
        const left = Math.min(Math.max(8, at.x - w / 2), width - w - 8);
        let top = at.y - h - 14;
        if (top < 64) top = at.y + 18;
        top = Math.min(Math.max(8, top), height - h - 8);
        setPos({ left, top });
    }, [at.x, at.y]);
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);
    return (
        <div
            className="mix-turn-menu-mask"
            onPointerDown={(event) => { downOnMaskRef.current = event.target === event.currentTarget; }}
            onClick={() => { if (downOnMaskRef.current) onClose(); downOnMaskRef.current = false; }}
            onContextMenu={(event) => event.preventDefault()}
        >
            <div
                ref={menuRef}
                className="mix-turn-menu"
                role="menu"
                style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}
                onClick={(event) => event.stopPropagation()}
            >
                {items.map((item) => (
                    <button
                        key={item.key}
                        type="button"
                        role="menuitem"
                        className="mix-turn-menu-item"
                        data-danger={item.danger ? "true" : undefined}
                        onClick={() => { onClose(); item.onSelect(); }}
                    >
                        {item.icon}
                        <span>{item.label}</span>
                    </button>
                ))}
            </div>
        </div>
    );
}

/**
 * 记住的值：顶栏下的一条横条，点开看全部。
 * 没有任何值时整条不存在——没配小票的对局界面不变。
 */
function StateBar({ state }: { state: MixState }) {
    const [open, setOpen] = useState(false);
    const items = Object.entries(state);
    if (!items.length) return null;
    return (
        <div className="mix-state-bar" data-open={open ? "true" : undefined}>
            <button type="button" className="mix-state-strip" onClick={() => setOpen((v) => !v)}>
                {items.slice(0, 3).map(([name, value]) => (
                    <span className="mix-state-chip" key={name}>
                        <i>{name}</i>
                        <b>{String(value)}</b>
                    </span>
                ))}
                {items.length > 3 ? <span className="mix-state-more">+{items.length - 3}</span> : null}
            </button>
            {open ? (
                <div className="mix-state-panel">
                    {items.map(([name, value]) => (
                        <div className="mix-state-row" key={name}>
                            <span>{name}</span>
                            <b>{String(value)}</b>
                        </div>
                    ))}
                </div>
            ) : null}
        </div>
    );
}

export function MixologyGame({ sessionId, onBack, onToast }: GameProps) {
    const [session, setSession] = useState<MixSession | null>(() => getMixSession(sessionId));
    const [input, setInput] = useState("");
    const [busy, setBusy] = useState(false);
    /**
     * 上一次生成失败：挂在失败时对局的最后一条上（通常是你刚发的那句），
     * 那句旁边亮一个红色感叹号、下面一行小字写原因。不落库——退出对局就没了，
     * 再生成一次、或者最后一条换了（删了、编辑了），它也就不显示了。
     */
    /** cut：写到一半超时 / 断线，写出来的那段已经存成这一轮，这行写「没写完」，按钮是续写 */
    const [failure, setFailure] = useState<{ turnId: string; message: string; cut?: boolean } | null>(null);
    const [failOpen, setFailOpen] = useState(false);
    /**
     * 正在写的那一段。模型每吐一小段就回调一次，一个 token 重渲染一次太浪费，
     * 所以先攒在 ref 里，按帧合批推给界面。
     */
    const [live, setLive] = useState("");
    const liveRef = useRef("");
    /** 流式途中的思维链（接口单独回传的那份）：模型还没开始写正文时先亮出折叠条 */
    const [liveThink, setLiveThink] = useState("");
    const liveThinkRef = useRef("");
    const liveFrameRef = useRef(0);
    const busyRef = useRef(false);
    const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
    /**
     * 编辑弹层的键盘适配（iOS）：弹层高、输入框更高，键盘一出 WebKit 会滚动整页
     * 去追光标，把弹层标题顶出屏幕（偶发，取决于光标位置与时序）。两手处理：
     * ① 给遮罩垫 padding-bottom = 键盘高度，弹层整体抬到键盘上方（78% 上限
     *    按剩余高度算，整个弹层都在可视区里，iOS 就没有追光标的理由）；
     * ② 页面还是被蹭走的话（visualViewport 偏移/window 滚动），立刻拉回。
     */
    const editMaskRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        if (!editing || typeof window === "undefined") return;
        const vv = window.visualViewport;
        let raf = 0;
        const sync = () => {
            raf = 0;
            const inset = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
            const mask = editMaskRef.current;
            if (mask) mask.style.paddingBottom = inset > 40 ? `${inset}px` : "";
            if (window.scrollY || (vv && vv.offsetTop > 1)) window.scrollTo(0, 0);
        };
        const request = () => { if (!raf) raf = requestAnimationFrame(sync); };
        sync();
        vv?.addEventListener("resize", request);
        vv?.addEventListener("scroll", request);
        window.addEventListener("scroll", request);
        return () => {
            if (raf) cancelAnimationFrame(raf);
            vv?.removeEventListener("resize", request);
            vv?.removeEventListener("scroll", request);
            window.removeEventListener("scroll", request);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 只关心开/关，别在每次敲字时重挂监听
    }, [Boolean(editing)]);
    const [confirm, setConfirm] = useState<{ type: "rewind" | "edit" | "retell" | "delete"; turnId: string } | { type: "refilter" } | null>(null);
    const [recipeOpen, setRecipeOpen] = useState(false);
    /** 发送键变成闪电时点开的那串快捷指令 */
    const [shortcutPopOpen, setShortcutPopOpen] = useState(false);
    const shortcutPopRef = useRef<HTMLDivElement | null>(null);
    const shortcutKeyRef = useRef<HTMLButtonElement | null>(null);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);
    /** 指令模式：输入框里写的发出去是一条系统指令（闪电菜单第一颗切进来，发完或点 × 切回） */
    const [instructionMode, setInstructionMode] = useState(false);
    /** 存好的系统指令（所有对局共用） */
    const [quickInstructions, setQuickInstructions] = useState<string[]>(() => loadMixQuickInstructions());
    /** 修改方案里写新系统指令的那个框 */
    const [instructDraft, setInstructDraft] = useState("");
    const instructDraftRef = useRef<HTMLTextAreaElement | null>(null);
    /** 这一局单独用的 API：选了只存在这一局上，不改全局默认 */
    const [apiPickerOpen, setApiPickerOpen] = useState(false);
    /** 长按消息弹出的菜单：哪一条、按在画面上哪一点（相对 .mix-game） */
    const [turnMenu, setTurnMenu] = useState<{ turnId: string; x: number; y: number } | null>(null);
    const gameRef = useRef<HTMLDivElement | null>(null);
    const pressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
    /** 修改方案标题旁的 ⓘ：点开才显示那句说明 */
    const [recipeNoteOpen, setRecipeNoteOpen] = useState(false);
    /** 这一局自己上传的背景图：有就盖过角色卡封面，只管这一局 */
    const [customBg, setCustomBg] = useState(() => loadMixSessionBg(sessionId));
    useEffect(() => { setCustomBg(loadMixSessionBg(sessionId)); }, [sessionId]);
    const bgFileRef = useRef<HTMLInputElement | null>(null);
    /** 局内的叠层编辑：排序 / 生效条件 / 移除，和吧台同一套编辑器 */
    const [slotEdit, setSlotEdit] = useState<MixMaterialKind | null>(null);
    const [slotPick, setSlotPick] = useState<MixMaterialKind | null>(null);
    /** 挑材料时点进了哪个文件夹（null = 最外层） */
    const [slotPickFolderId, setSlotPickFolderId] = useState<string | null>(null);
    useEffect(() => { setSlotPickFolderId(null); }, [slotPick]);
    // 角色卡不分文件夹
    const slotPickFolders = slotPick && slotPick !== "character" ? loadMixFolders() : [];
    const slotPickFolder = slotPickFolders.find((f) => f.id === slotPickFolderId) ?? null;
    const slotPickView = slotPick
        ? groupByMixFolder(listMixPickables(slotPick), slotPickFolders, loadMixFolderPlaces(), slotPickFolder?.id ?? null)
        : { groups: [], items: [] };
    /**
     * 局内材料编辑器：复用酒柜的创建弹窗（MixMaterialEditor），觉得哪里不对味
     * 不用退出对局回酒柜改。slot 有值 = 从某格的「+」新建，保存后顺手放进那一格。
     */
    const [matEditor, setMatEditor] = useState<{ kind: MixMaterialKind; initial?: MixMaterial; slot?: MixMaterialKind } | null>(null);
    // 编辑弹窗标题旁 ⓘ 的开合，同酒柜：每次打开都从收起开始
    const [matGuideOpen, setMatGuideOpen] = useState(false);
    useEffect(() => { setMatGuideOpen(false); }, [matEditor]);
    const [wheelIndex, setWheelIndex] = useState(0);
    /**
     * 酒柜外部变更计数：小卷（吉祥物工具）改完材料会广播这个事件，对局里的
     * 画布/小票/装饰都是渲染时从酒柜现取的，靠它促使下面两个 useMemo 重取——
     * 否则开着的对局要退出重进才能看到小卷刚写的开场画布。
     */
    const [cabinetTick, setCabinetTick] = useState(0);
    useEffect(() => {
        const bump = () => setCabinetTick((t) => t + 1);
        window.addEventListener(MIX_CABINET_UPDATED_EVENT, bump);
        return () => window.removeEventListener(MIX_CABINET_UPDATED_EVENT, bump);
    }, []);
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const wheelRef = useRef<HTMLDivElement | null>(null);
    /**
     * 滚动落点：还没开口的局停在扉页顶上（开场画布要从头看），聊过的局停在最新一条上。
     * free = 用户自己翻过了，别再拽他。
     */
    const stickRef = useRef<"top" | "bottom" | "free">("bottom");
    /**
     * 懒加载：收起的更早轮次数（从头数）。记"收起几条"而不是"露出几条"：
     * 回溯把后面的轮次砍掉时，收起的那些不会因此从顶上冒出来把画面往下推——
     * 用户正停在被回溯的那一轮上，iOS 没有 scroll anchoring，顶上一长就跳走了。
     */
    const [hiddenTurnCount, setHiddenTurnCount] = useState(0);
    /**
     * 展开更早的轮次后，把原来最上面那条钉在屏幕上原来的位置：新插进来的轮次里
     * 小票/小剧场 iframe 是异步报高的，头一两秒内容会连着长高几次，每次报高都按锚点重落一次，
     * iOS Safari 没有 scroll anchoring，不这么做就会被推得乱跳。
     */
    const loadMoreAnchorRef = useRef<{ turnId: string; top: number; until: number } | null>(null);

    const handleWheelScroll = useCallback(() => {
        const el = wheelRef.current;
        if (!el) return;
        const center = el.scrollLeft + el.clientWidth / 2;
        let best = 0;
        let bestDist = Infinity;
        Array.from(el.children).forEach((child, i) => {
            const c = child as HTMLElement;
            const mid = c.offsetLeft + c.offsetWidth / 2;
            const dist = Math.abs(mid - center);
            if (dist < bestDist) { bestDist = dist; best = i; }
        });
        setWheelIndex(best);
    }, []);

    // 封面 / 小票渲染代码 / 装饰 CSS：按方案槽位从酒柜现取
    const assets = useMemo(() => {
        if (!session) return { cover: "", tickets: [] as { id: string; html: string }[], garnishCss: "", aiEncores: [] as { id: string; html: string }[], encoreStatics: [] as { id: string; html: string }[], canvasHtml: "", filterRules: undefined as MixFilterRule[] | undefined };
        // 渲染侧同样吃生效条件：夜里才生效的装饰、到点才演的小剧场，靠的就是这一步
        const { entries } = resolveMixRecipeMaterials(session.recipe);
        const active = pickActiveMixMaterials(entries, buildMixConditionContext(session));
        const character = active.character?.[0] ?? null;
        // 小票/尾调是多块并行：条件命中的全部在场，每件各自成块各渲染各的
        const tickets = (active.ticket ?? [])
            .filter((m): m is MixTicketMaterial => m.kind === "ticket")
            .map((m) => ({ id: m.id, html: m.renderHtml?.trim() ?? "" }))
            .filter((t) => t.html);
        const encoreMats = (active.encore ?? []).filter((m) => m.kind === "encore");
        // 写了契约 = AI 小剧场（按轮渲染）；没写契约 = 静态小品（挂在对话末尾）
        const aiEncores: { id: string; html: string }[] = [];
        const encoreStatics: { id: string; html: string }[] = [];
        for (const m of encoreMats) {
            if (m.kind !== "encore") continue;
            const html = mixEncoreRenderHtml(m).trim();
            if (!html) continue;
            (m.contract?.trim() ? aiEncores : encoreStatics).push({ id: m.id, html });
        }
        // 装饰与滤网是累加型：条件命中的几件按顺序叠加 / 串联
        const garnishCss = (active.garnish ?? [])
            .map((m) => (m.kind === "garnish" ? m.css.trim() : ""))
            .filter(Boolean)
            .join("\n\n");
        const filterRules = (active.filter ?? []).flatMap((m) => (m.kind === "filter" ? m.rules : []));
        return {
            cover: character?.cover ?? "",
            tickets,
            garnishCss,
            filterRules: filterRules.length ? filterRules : undefined,
            aiEncores,
            encoreStatics,
            // 开场画布：对局里作为故事扉页躺在滚动区最顶上，往上翻可见
            // 开场画布：作者会在里面写 {{user}} / {{char}}，而画布是原样进 iframe 的，
            // 不经过提示词装配，所以在这里替换掉，否则玩家看到的是字面的「{{user}}」
            canvasHtml: character?.kind === "character"
                ? applyMixMacros(
                    (character as MixCharacterCard).canvas?.trim() ?? "",
                    session.charName,
                    session.userName || MIX_DEFAULT_USER_NAME,
                    session.state,
                    { escapeHtml: true },
                )
                : "",
        };
    }, [session, cabinetTick]);

    /**
     * 条件命中、且写了界面的机括：这些是要常驻在对局画面上的界面。
     * 不设数量上限——每件一个 iframe，多开吃内存是玩家自己的选择，
     * 真糊满屏幕还有「一键收起」的逃生口。
     * 摆放取材料自己写的那份；玩家在这一局里拖动过的，以拖过的为准。
     */
    /**
     * 这一局的快捷指令：方案里设了「点快捷指令」条件的材料，按槽位顺序、按钮上的字去重。
     * 材料从酒柜里删了的不算——点了也没东西进场。
     */
    const shortcuts = useMemo(() => {
        if (!session) return [] as string[];
        const { entries } = resolveMixRecipeMaterials(session.recipe);
        const labels: string[] = [];
        for (const kind of MIX_SLOT_ORDER) {
            for (const { entry } of entries[kind] ?? []) {
                const label = entry.when?.type === "shortcut" ? entry.when.label.trim() : "";
                if (label && !labels.includes(label)) labels.push(label);
            }
        }
        return labels;
    }, [session, cabinetTick]); // eslint-disable-line react-hooks/exhaustive-deps

    /** 这一局生效的全部机括（沙盒的与信任模式的都在） */
    const activeMechanisms = useMemo(() => {
        if (!session) return [] as MixMechanismMaterial[];
        const { entries } = resolveMixRecipeMaterials(session.recipe);
        const active = pickActiveMixMaterials(entries, buildMixConditionContext(session));
        return (active.mechanism ?? []).filter((m): m is MixMechanismMaterial => m.kind === "mechanism");
    }, [session, cabinetTick]); // eslint-disable-line react-hooks/exhaustive-deps
    /** 信任模式的机括：代码直接在页面里跑，坑位由 MixTrustedSlot 挂 */
    const trustedMechanisms = useMemo(() => activeMechanisms.filter((m) => m.trusted && m.script?.trim()), [activeMechanisms]);
    const panels = useMemo(() => {
        if (!session) return [] as { material: MixMechanismMaterial; layout: MixPanelLayout }[];
        return activeMechanisms
            .filter((m) => !m.trusted && Boolean(m.panelHtml?.trim()))
            .map((material) => {
                const base = mixPanelLayoutOf(material);
                if (!base) return null;
                const moved = session.panelBox?.[material.id];
                return { material, layout: moved ? { ...base, ...moved } : base };
            })
            .filter((item): item is { material: MixMechanismMaterial; layout: MixPanelLayout } => item !== null);
    }, [session, activeMechanisms]);

    // 机括声明了连接器而本机没配：进局时提醒一次（同一局只提一次），
    // 免得玩家点了半天按钮才在沙盒里看到一条报错
    const missingWarnedRef = useRef("");
    useEffect(() => {
        const missing = activeMechanisms.flatMap((material) =>
            (material.connectors ?? []).filter((name) => !findMixConnector(name)).map((name) => ({ material: material.name, name })));
        if (!missing.length) return;
        const key = missing.map((m) => `${m.material}:${m.name}`).join("|");
        if (missingWarnedRef.current === key) return;
        missingWarnedRef.current = key;
        const first = missing[0];
        onToast(`机括「${first.material}」需要连接器「${first.name}」，到酒柜的「连接器」里创建一个再来。`);
    }, [activeMechanisms, onToast]);

    /**
     * 按挂点分组：float 走悬浮层（老形态），header/inputbar-* 由宿主画按钮开合，
     * flow-* 作为内嵌卡进滚动流。按钮与容器都是宿主画的，沙盒只管格子里的内容。
     */
    const slotGroups = useMemo(() => {
        const groups = {
            float: [] as typeof panels,
            header: [] as typeof panels,
            "inputbar-left": [] as typeof panels,
            "inputbar-right": [] as typeof panels,
            "flow-top": [] as typeof panels,
            "flow-bottom": [] as typeof panels,
            hidden: [] as typeof panels,
        };
        for (const item of panels) groups[mixPanelSlotOf(item.layout)].push(item);
        return groups;
    }, [panels]);

    /** 本局记忆（长期 / 短期记忆、剧情摘要开关） */
    const [memoryOpen, setMemoryOpen] = useState(false);
    // 长期记忆在后台总结，没成的话说一声（成了不打扰，本局记忆里看得到）
    useEffect(() => {
        const onMemory = (event: Event) => {
            const detail = (event as CustomEvent<{ sessionId?: string; error?: string }>).detail;
            if (detail?.sessionId === sessionId && detail.error) onToast("长期记忆没总结成，下一轮再试。原因在「本局记忆」里。");
        };
        window.addEventListener(MIX_MEMORY_EVENT, onMemory);
        return () => window.removeEventListener(MIX_MEMORY_EVENT, onMemory);
    }, [sessionId, onToast]);
    /** 回传原文：最近几轮发原文，默认不限。只裁请求内容，存储与界面回放完整；随对局保存 */
    const setHistoryLimit = useCallback((limit: number | undefined) => {
        const current = getMixSession(sessionId);
        if (!current) return;
        const next: MixSession = { ...current };
        if (limit && limit > 0) next.historyLimit = Math.floor(limit);
        else delete next.historyLimit;
        saveMixSession(next);
        setSession(getMixSession(sessionId));
    }, [sessionId]);

    /** 剧情摘要：开关随对局保存；摘要列表里可以逐轮改、给没写的补一条 */
    const [summaryOpen, setSummaryOpen] = useState(false);
    const [summaryEdit, setSummaryEdit] = useState<{ id: string; draft: string } | null>(null);
    const setSummaryMemory = useCallback((on: boolean) => {
        const current = getMixSession(sessionId);
        if (!current) return;
        const next: MixSession = { ...current };
        if (on) next.summaryMemory = true;
        else delete next.summaryMemory;
        saveMixSession(next);
        setSession(getMixSession(sessionId));
    }, [sessionId]);

    /** 按钮位面板的开合，按局记忆；关着的不渲染（要留住的状态放机括存储桶） */
    const dockOpen = session?.panelOpen ?? {};
    const toggleDock = useCallback((materialId: string) => {
        const current = getMixSession(sessionId);
        if (!current) return;
        const next = { ...(current.panelOpen ?? {}) };
        next[materialId] = !next[materialId];
        saveMixSession({ ...current, panelOpen: next });
        setSession(getMixSession(sessionId));
    }, [sessionId]);

    /**
     * 对白按钮：声明了 dialogueButton 的机括，宿主替它在每句「对白」后画一颗图标。
     * 点击把这句话递进它的界面（sendMixDialogue），界面用 mix.mark 回报状态改图标。
     * 按钮位（header/inputbar-*）的面板关着时收不到，先替玩家打开再递。
     */
    // 代码里登记的对白按钮（mix.dialogueButton）：materialId → 图标/提示。进局先拿上一次记住的，
    // 代码跑起来重新登记后覆盖；按钮位面板关着代码没跑时，靠记住的那份先把按钮画出来
    const [runtimeButtons, setRuntimeButtons] = useState<Record<string, MixDialogueButton>>(() => ({ ...(getMixSession(sessionId)?.dialogueButtons ?? {}) }));
    const handleDialogueButton = useCallback((materialId: string, button: MixDialogueButton | null) => {
        setRuntimeButtons((prev) => {
            const same = button ? prev[materialId]?.icon === button.icon && (prev[materialId]?.title ?? "") === (button.title ?? "") : !prev[materialId];
            if (same) return prev;
            const next = { ...prev };
            if (button) next[materialId] = button; else delete next[materialId];
            const current = getMixSession(sessionId);
            if (current) saveMixSession({ ...current, dialogueButtons: Object.keys(next).length ? next : undefined });
            return next;
        });
    }, [sessionId]);
    const dialogueActions = useMemo(
        () => activeMechanisms
            .map((material) => ({ material, button: runtimeButtons[material.id] ?? material.dialogueButton }))
            .filter(({ material, button }) => button?.icon && (material.trusted ? material.script?.trim() : material.panelHtml?.trim()))
            .map(({ material, button }) => ({ key: material.id, icon: button!.icon, title: button!.title || material.name })),
        [activeMechanisms, runtimeButtons],
    );
    const [dialogueStates, setDialogueStates] = useState<Record<string, string>>({});
    const handlePanelMark = useCallback((materialId: string, id: string, state: string) => {
        setDialogueStates((prev) => {
            const key = `${materialId}|${id}`;
            if ((prev[key] || "") === state) return prev;
            const next = { ...prev };
            if (state) next[key] = state;
            else delete next[key];
            return next;
        });
    }, []);
    const handleDialogueTap = useCallback((materialId: string, segmentId: string, text: string, turnId: string) => {
        // 这次点击是宿主拿到的唯一手势：趁现在把播放元素解锁，机括稍后 mix.play 才放得出声（iOS）
        primeMixAudio();
        if (trustedMechanisms.some((m) => m.id === materialId)) {
            sendMixTrustedDialogue(sessionId, materialId, { id: segmentId, text, turnId });
            return;
        }
        const item = panels.find(({ material }) => material.id === materialId);
        if (!item) return;
        const slot = mixPanelSlotOf(item.layout);
        if ((slot === "header" || slot === "inputbar-left" || slot === "inputbar-right") && !(getMixSession(sessionId)?.panelOpen?.[materialId])) {
            toggleDock(materialId);
        }
        sendMixDialogue(materialId, { id: segmentId, text, turnId });
    }, [panels, trustedMechanisms, sessionId, toggleDock]);
    const dialogueFor = useCallback((turnId: string): MixProseDialogue | undefined => {
        if (!dialogueActions.length) return undefined;
        return {
            actions: dialogueActions,
            states: dialogueStates,
            idPrefix: `${turnId}:`,
            onTap: (key, segmentId, text) => handleDialogueTap(key, segmentId, text, turnId),
        };
    }, [dialogueActions, dialogueStates, handleDialogueTap]);

    /**
     * 机括界面的逃生口。摆放完全交给创作者之后，理论上存在"一块面板糊满整个屏幕、
     * 连输入框都点不到"的材料——不靠限制排版来防，靠这里一键收掉、一键归位。
     */
    const [panelsHidden, setPanelsHidden] = useState(false);

    /** 把这一局里拖过的摆放全部丢掉，退回材料自己写的那份 */
    const resetPanelBoxes = useCallback(() => {
        const current = getMixSession(sessionId);
        if (!current?.panelBox) return;
        const next = { ...current };
        delete next.panelBox;
        saveMixSession(next);
        setSession(getMixSession(sessionId));
    }, [sessionId]);

    /** 玩家把面板拖过/拉过之后记在这一局里，不回写材料 */
    const handlePanelBox = useCallback((materialId: string, box: { x: number; y: number; w: number; h: number }) => {
        const current = getMixSession(sessionId);
        if (!current) return;
        const previous = current.panelBox?.[materialId];
        if (previous && previous.x === box.x && previous.y === box.y && previous.w === box.w && previous.h === box.h) return;
        saveMixSession({ ...current, panelBox: { ...(current.panelBox ?? {}), [materialId]: { ...(previous ?? {}), ...box } } });
        setSession(getMixSession(sessionId));
    }, [sessionId]);

    /** 界面写自己的存储 */
    const handlePanelStore = useCallback((materialId: string, store: Record<string, string>) => {
        const current = getMixSession(sessionId);
        if (!current) return;
        // 手改记在当前这一轮上：日后编辑早先某轮重画时，走到这里会再盖一次
        saveMixSession(recordMixPanelStore(current, materialId, store));
        setSession(getMixSession(sessionId));
    }, [sessionId]);

    /** 界面写记住的值 */
    const handlePanelState = useCallback((patch: Record<string, string | number>) => {
        const current = getMixSession(sessionId);
        if (!current) return;
        saveMixSession({ ...current, state: { ...(current.state ?? {}), ...patch } });
        setSession(getMixSession(sessionId));
    }, [sessionId]);

    /**
     * 把记住的值挂成对局根节点上的 CSS 变量，装饰里可以直接用：
     *   .mix-game { background: hsl(calc(var(--mix-state-好感度) * 2) 40% 12%); }
     * 变量名里的空白和引号会被换成下划线，避免拼出非法的自定义属性名。
     */
    const stateCssVars = useMemo(() => {
        const vars: Record<string, string> = {};
        for (const [name, value] of Object.entries(session?.state ?? {})) {
            const safe = name.trim().replace(/[\s"'\\;:{}()]/g, "_");
            if (safe) vars[`--mix-state-${safe}`] = String(value);
        }
        return vars as CSSProperties;
    }, [session?.state]);

    /** 上一次 scroll 事件时的位置：撒手判定靠它识别滚动方向 */
    const lastTopRef = useRef(0);

    /** 按当前落点滚一次 */
    const applyStick = useCallback(() => {
        const el = scrollRef.current;
        if (!el || stickRef.current === "free") return;
        el.scrollTop = stickRef.current === "top" ? 0 : el.scrollHeight;
        lastTopRef.current = el.scrollTop;
    }, []);

    /**
     * 进对局定一次落点：没人开过口的局停在扉页顶上（开场画布要从头看），聊过的停在最新一条上。
     * 只认 sessionId——定完就撒手，后面翻页（free）和发言（bottom）都能改它，这里不再回头覆盖。
     * 以前这个 effect 还挂着 busy 和 turns.length：一发言 busy 先翻 true，而用户那一轮要等
     * 落杯前钩子跑完才落库，这一拍读到的还是「没人开过口」，于是把人拽回了扉页顶上。
     *
     * 用 useLayoutEffect 在首帧绘制前就把落点钉好，配合入场幕布（entering）：
     * 滚动区里的小票/小剧场/画布 iframe 都是异步量高的，头几百毫秒内容会连着长高几次，
     * 当着用户的面就是「点进去闪好几下」。幕布期间不可见、每次报高都在幕后重新落位，
     * 揭幕那一刻已经停在正确位置。
     */
    const [entering, setEntering] = useState(true);
    useLayoutEffect(() => {
        setEntering(true);
        loadMoreAnchorRef.current = null;
        const entered = getMixSession(sessionId);
        setHiddenTurnCount(Math.max(0, (entered?.turns.length ?? 0) - MIX_INITIAL_TURNS));
        stickRef.current = (entered?.turns ?? []).some((turn) => turn.role === "user") ? "bottom" : "top";
        applyStick();
        const timer = window.setTimeout(() => {
            applyStick();
            setEntering(false);
        }, 400);
        return () => window.clearTimeout(timer);
    }, [sessionId, applyStick]);

    /** 内容长高了（新一轮到达、生成态切换、流式又写出一段）按当前落点再落一次 */
    useEffect(() => {
        applyStick();
    }, [session?.turns.length, busy, live, failure, failOpen, applyStick]);

    /**
     * 滚动区里的沙盒 iframe——开场画布、每轮的小票与小剧场、末尾的静态小品——高度都是
     * 里面量好再 postMessage 报上来的：挂载那一刻它们只有几十像素，等报上真实高度，
     * 下面的内容整体被推下去。Chrome 有 scroll anchoring 会自己补偿，iOS Safari 没有，
     * 滚动位置原地不动，于是就停在中间——既不贴顶也不贴底。
     *
     * 这里直接听两种画布的高度消息，比给每个组件挂 onHeight 稳：
     * 一是小票/小剧场那几个框本来就没有回调，二是 RichFrame 的 onHeight 是在 setHeight
     * 之后同步调的，那一刻新高度还没提交进 DOM，落点会按旧的 scrollHeight 算，等于白落。
     * 隔两帧再落，确保 React 提交完、浏览器也重新布局过。
     */
    const restoreLoadMoreAnchor = useCallback((): boolean => {
        const anchor = loadMoreAnchorRef.current;
        const el = scrollRef.current;
        if (!anchor || !el) return false;
        if (Date.now() > anchor.until) { loadMoreAnchorRef.current = null; return false; }
        const target = el.querySelector<HTMLElement>(`[data-turn-id="${anchor.turnId}"]`);
        if (!target) return false;
        const now = target.getBoundingClientRect().top - el.getBoundingClientRect().top;
        el.scrollTop += now - anchor.top;
        lastTopRef.current = el.scrollTop;
        return true;
    }, []);

    useEffect(() => {
        const onFrameResize = (event: MessageEvent) => {
            const data = event.data as Record<string, unknown> | null;
            if (!data || data.type !== "resize") return;
            if (data.source !== "mix-rich-frame" && data.source !== "mix-ticket-frame") return;
            requestAnimationFrame(() => requestAnimationFrame(() => { if (!restoreLoadMoreAnchor()) applyStick(); }));
        };
        window.addEventListener("message", onFrameResize);
        return () => window.removeEventListener("message", onFrameResize);
    }, [applyStick, restoreLoadMoreAnchor]);

    /** 展开更早的一批：先记下最上面那条在屏幕上的位置，展开后钉回去；同时撒手，不再跟底 */
    const loadMoreTurns = useCallback(() => {
        const el = scrollRef.current;
        const first = el?.querySelector<HTMLElement>("[data-turn-id]");
        if (el && first) {
            loadMoreAnchorRef.current = {
                turnId: first.dataset.turnId ?? "",
                top: first.getBoundingClientRect().top - el.getBoundingClientRect().top,
                until: Date.now() + 2500,
            };
        }
        stickRef.current = "free";
        setHiddenTurnCount((count) => Math.max(0, count - MIX_LOAD_MORE_TURNS));
    }, []);
    useLayoutEffect(() => { restoreLoadMoreAnchor(); }, [hiddenTurnCount, restoreLoadMoreAnchor]);

    /**
     * 轮数变了跟着修正收起数：
     * · 变少（回溯/撤回）：只保证还露着几条，不多露——不然顶上冒出旧轮次把画面推下去；
     * · 变多（新一轮到了）且正贴着底：把顶上多出来的收掉，常驻的 iframe 数量不随长局增长。
     */
    const turnCount = session?.turns.length ?? 0;
    useLayoutEffect(() => {
        setHiddenTurnCount((hidden) => {
            const maxHidden = Math.max(0, turnCount - MIX_MIN_VISIBLE_TURNS);
            if (hidden > maxHidden) return maxHidden;
            if (stickRef.current === "bottom") return Math.max(hidden, turnCount - MIX_INITIAL_TURNS);
            return hidden;
        });
    }, [turnCount]);

    /**
     * 用户自己翻页了就撒手，别在画布撑高时把他拽回去。
     * 「翻页」只认真实手势（滚轮/触摸/按压），不认 scroll 事件本身——
     * iframe 报高会让 scrollHeight 在钉底之后又变大，等 scroll 回调执行时
     * gapBottom 已经是新长出来的那截，按距离判定会把这误当成用户翻走，
     * 从此不再跟底，人就停在半路。没有手势的偏离一律视为内容重排，立刻拉回。
     */
    const gestureAtRef = useRef(0);
    const markGesture = useCallback(() => { gestureAtRef.current = Date.now(); }, []);
    const handleScroll = useCallback(() => {
        const el = scrollRef.current;
        if (!el) return;
        const prevTop = lastTopRef.current;
        lastTopRef.current = el.scrollTop;
        if (stickRef.current === "free") return;
        const gapTop = el.scrollTop;
        const gapBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        const stuck = stickRef.current === "top" ? gapTop <= 8 : gapBottom <= 8;
        if (stuck) return;
        // 用户意图两条通路缺一不可：
        // ① 手势（滚轮/触摸/按压，1.6s 覆盖惯性尾巴）——但手指落在小票/小剧场/画布的
        //    iframe 上时触摸事件被沙盒吃掉、不冒泡，外层什么都收不到；
        // ② 方向启发兜住 ① 的盲区：贴底时 scrollTop 变小（在往上挪）、贴顶时变大，
        //    只有用户滚动才会朝"背离锚点"的方向动——内容重排只会把落点甩远，不会反向。
        const movedAway = stickRef.current === "bottom"
            ? el.scrollTop < prevTop - 1
            : el.scrollTop > prevTop + 1;
        if (movedAway || Date.now() - gestureAtRef.current < 1600) stickRef.current = "free";
        else applyStick();
    }, [applyStick]);

    useEffect(() => () => abortRef.current?.abort(), []);
    /** 这次中断是你按了「停止输出」（不是退出对局时顺手掐掉的）：只有这种才弹「已停止输出」 */
    const stoppedRef = useRef(false);

    // 进对局：还没开口的局用当前角色卡重取开场白。
    // 开场白是建局时写死进 turns[0] 的一条消息，作者改完卡回来本来看不到新的那句；
    // 已经聊过的局不动（refreshMixOpening 自己判），那是真实历史。
    useEffect(() => {
        const res = refreshMixOpening(sessionId);
        if (res?.changed) {
            setSession(res.session);
            onToast("开场白已更新为角色卡最新的一版。");
        }
    }, [sessionId, onToast]);

    // 开局选了「定制开场白」：进来时对局还空着，就先让模型写一段（停了 / 没写出来，点「重说」再写）。
    // 延后一拍再发：开发期严格模式「挂载 → 卸载 → 再挂载」，卸载那下会掐掉刚发出的请求
    const autoOpeningRef = useRef<(() => void) | null>(null);
    useEffect(() => {
        const timer = window.setTimeout(() => autoOpeningRef.current?.(), 0);
        return () => window.clearTimeout(timer);
    }, [sessionId]);

    // 退出对局：跑一次收摊钩子并收掉这一局的全部沙盒，别让它们挂在页面上。
    // 延后一拍再判：开发期的严格模式会「挂载 → 立刻卸载 → 再挂载」，
    // 直接在清理函数里收摊会在刚进对局时就把这一局收掉。
    useEffect(() => {
        liveMixGames.add(sessionId);
        return () => {
            liveMixGames.delete(sessionId);
            window.setTimeout(() => {
                if (!liveMixGames.has(sessionId)) void runMixSessionEnd(sessionId);
            }, 0);
        };
    }, [sessionId]);

    /**
     * 界面以玩家身份发一句话：走的是和输入框一模一样的路径，不是特权通道。
     * 声明放在「对局不存在」的提前返回之前——Hook 的调用顺序不能随渲染变；
     * 真正的实现在下面挂到 sayRef 上，传给界面的这个函数身份始终不变。
     */
    const sayRef = useRef<(text: string) => void>(() => {});
    const handlePanelSay = useCallback((text: string) => { sayRef.current(text); }, []);

    /**
     * 信任模式机括的宿主能力：与沙盒面板同一套语义（存储、记住的值、发言、连接器、播放、
     * 对白按钮状态、提示），只是直接以函数递给页面里跑的代码。
     */
    const trustedHost = useMemo<MixTrustedHost>(() => ({
        getState: () => getMixSession(sessionId)?.state ?? {},
        getStore: (materialId) => getMixSession(sessionId)?.mechanismStore?.[materialId] ?? {},
        setStore: (materialId, store) => handlePanelStore(materialId, store),
        setState: (patch) => handlePanelState(patch),
        say: (text) => { const t = text.trim().slice(0, 2000); if (t) handlePanelSay(t); },
        toast: (text) => { const t = text.trim().slice(0, 120); if (t) onToast(t); },
        mark: (materialId, id, state) => handlePanelMark(materialId, id, state),
        dialogueButton: (materialId, button) => handleDialogueButton(materialId, button),
        call: async (materialId, name, params) => {
            const material = getMixMaterial(materialId);
            const declared = material?.kind === "mechanism" ? material.connectors ?? [] : [];
            const key = name.trim().toLowerCase();
            if (!declared.includes(key)) throw new Error(`这件机括没有声明连接器「${key}」。`);
            const connector = findMixConnector(key);
            if (!connector) { const err = new Error(`本机还没有叫「${key}」的连接器，到酒柜的「连接器」里创建一个。`); (err as Error & { missing?: boolean }).missing = true; throw err; }
            const normalized = normalizeMixConnectorParams(params);
            if ("err" in normalized) throw new Error(normalized.err);
            if (!takeMixConnectorQuota(materialId)) throw new Error("调用太频繁：每件机括每分钟最多 30 次。");
            const result = await runMixConnector(connector, normalized.params);
            if (!result.ok) throw new Error(result.error);
            return { status: result.status, data: result.data };
        },
        play: (materialId, id, audio, type) => {
            const blob = audioToBlob(audio, type);
            if (!blob) { onToast("机括递上来的音频格式不对（要 data: URL、ArrayBuffer 或 Blob，24MB 以内）。"); return; }
            playMixAudio(blob, {
                onStart: () => { if (id) handlePanelMark(materialId, id, "playing"); },
                onEnd: () => { if (id) handlePanelMark(materialId, id, ""); },
                onError: (message) => { if (id) handlePanelMark(materialId, id, ""); onToast(message); },
            });
        },
        stop: () => stopMixAudio(),
        charName: () => getMixSession(sessionId)?.charName ?? "",
        userName: () => getMixSession(sessionId)?.userName || MIX_DEFAULT_USER_NAME,
    }), [sessionId, handlePanelStore, handlePanelState, handlePanelSay, handlePanelMark, onToast, handleDialogueButton]);

    // 进对局建实例（材料改过会重建），离开时收掉
    useEffect(() => {
        for (const material of trustedMechanisms) ensureMixTrusted(sessionId, material, trustedHost);
    }, [sessionId, trustedMechanisms, trustedHost]);
    useEffect(() => () => disposeMixTrusted(sessionId), [sessionId]);

    /** 给坑位组件的公共参数 */
    const trustedBase = session
        ? { state: session.state ?? {}, charName: session.charName, userName: session.userName || MIX_DEFAULT_USER_NAME }
        : null;


    /**
     * 输入框空着（又不在指令模式）：发送键换成闪电，点开往上弹出一串——第一颗「系统指令…」，
     * 「输入栏常驻」开着时后面再跟这局的快捷指令；一打字就变回发送（弹出的那串也收掉）。
     */
    const shortcutKeyShown = Boolean(session) && !input.trim() && !instructionMode;
    useEffect(() => {
        if (!shortcutKeyShown || busy) setShortcutPopOpen(false);
    }, [shortcutKeyShown, busy]);
    /**
     * 输入框跟着字变高：先缩回一行量出内容要多高，再撑到那么高；到 max-height（美化可改）为止，
     * 再多就在框里滚。两边的键靠输入栏的 align-items: flex-end 留在底下。
     * 正文本来就停在最底下的话，输入栏变高后接着贴底，最后一句不会被盖住。
     */
    useLayoutEffect(() => {
        const el = inputRef.current;
        if (!el) return;
        const stage = scrollRef.current;
        const atBottom = stage ? stage.scrollHeight - stage.scrollTop - stage.clientHeight < 4 : false;
        fitMixTextarea(el);
        if (stage && atBottom) stage.scrollTop = stage.scrollHeight;
        // 切进 / 切出指令模式：输入栏顶上多 / 少一行，也要重新贴底
    }, [input, instructionMode]);
    // 修改方案里写系统指令的框：同样一行起、跟着字长高
    useLayoutEffect(() => {
        if (instructDraftRef.current) fitMixTextarea(instructDraftRef.current);
    }, [instructDraft, recipeOpen]);
    useEffect(() => {
        if (!shortcutPopOpen) return;
        // 点别处就收：不铺遮罩，点到正文、滚动都照常生效
        const onDown = (event: PointerEvent) => {
            const target = event.target as Node;
            if (shortcutPopRef.current?.contains(target) || shortcutKeyRef.current?.contains(target)) return;
            setShortcutPopOpen(false);
        };
        document.addEventListener("pointerdown", onDown, true);
        return () => document.removeEventListener("pointerdown", onDown, true);
    }, [shortcutPopOpen]);

    if (!session) {
        return (
            <div className="mix-game">
                <div className="mix-game-header">
                    <button type="button" className="mix-icon-btn" onClick={onBack} aria-label="返回"><ChevronLeft size={20} /></button>
                    <div className="mix-game-title">对局不存在</div>
                    <span style={{ width: 32 }} />
                </div>
            </div>
        );
    }

    /**
     * send：这次是发言（发出去的那句要先落库）；restore：失败时放回输入框的字。
     * 发言在落库之前就失败了（比如落杯前钩子出错），这句话根本没进对局，
     * 没有哪条消息可挂感叹号，只能退回弹一句提示。
     */
    const run = async (action: (signal: AbortSignal, commit: () => void, onDelta: (chunk: string, kind?: "think") => void) => Promise<unknown>, opts?: { send?: boolean; restore?: string }) => {
        if (busy) return;
        setFailure(null);
        setFailOpen(false);
        const tailBefore = getMixSession(sessionId)?.turns.at(-1)?.id;
        const controller = new AbortController();
        abortRef.current = controller;
        stoppedRef.current = false;
        setBusy(true);
        busyRef.current = true;
        liveRef.current = "";
        setLive("");
        liveThinkRef.current = "";
        setLiveThink("");
        const commit = () => setSession(getMixSession(sessionId));
        const onDelta = (chunk: string, kind?: "think") => {
            if (kind === "think") liveThinkRef.current += chunk;
            else liveRef.current += chunk;
            if (liveFrameRef.current) return;
            liveFrameRef.current = window.requestAnimationFrame(() => {
                liveFrameRef.current = 0;
                setLive(liveRef.current);
                setLiveThink(liveThinkRef.current);
            });
        };
        try {
            const pending = action(controller.signal, commit, onDelta);
            // 重说/回溯那几条在第一个 await 之前就落库了，立刻回读让界面先变；
            // 发送那条的落库晚于这一拍（落杯前钩子是异步的），由引擎回调 commit 补上
            commit();
            const result = await pending;
            commit();
            // 停止输出、写出来的那半截存下了：也说一声停了
            if (stoppedRef.current) onToast("已停止输出");
            // 写到一半超时 / 断线：写出来的已经存下了，在这条下面标「没写完」
            const cut = result && typeof result === "object" && "cutOff" in result ? (result as { cutOff?: string; turn?: { id: string } }) : null;
            if (cut?.cutOff && cut.turn && !stoppedRef.current) setFailure({ turnId: cut.turn.id, message: cut.cutOff, cut: true });
        } catch (error) {
            commit();
            const message = error instanceof Error ? error.message : "生成失败，请重试。";
            if (!controller.signal.aborted) {
                const tail = getMixSession(sessionId)?.turns.at(-1);
                if (!tail || (opts?.send && tail.id === tailBefore)) {
                    onToast(message);
                    const restore = opts?.restore;
                    if (restore) setInput((current) => current || restore);
                } else {
                    setFailure({ turnId: tail.id, message });
                }
            } else if (stoppedRef.current) {
                onToast("已停止输出");
            }
        } finally {
            if (liveFrameRef.current) {
                window.cancelAnimationFrame(liveFrameRef.current);
                liveFrameRef.current = 0;
            }
            liveRef.current = "";
            setLive("");
            liveThinkRef.current = "";
            setLiveThink("");
            busyRef.current = false;
            setBusy(false);
        }
    };

    autoOpeningRef.current = () => {
        const fresh = getMixSession(sessionId);
        if (!fresh || fresh.openingIndex !== MIX_OPENING_GENERATE || fresh.turns.length) return;
        stickRef.current = "bottom";
        void run((signal, _commit, onDelta) => generateMixOpening(sessionId, signal, onDelta));
    };

    /**
     * 停止输出：掐断这次请求，已经写出来的那段留下，存成这一轮的回复（写到哪留到哪）。
     * 一个字正文都还没写出来就停：什么都不存，你刚发的那句留着，想要可以重说或续写。
     * 退出对局时顺手掐断的不算这个，照旧不存。
     */
    const stopGeneration = () => {
        if (!busyRef.current || !abortRef.current) return;
        stoppedRef.current = true;
        stopMixKeepingPartial(abortRef.current);
    };

    /** 点快捷指令：气泡上只有按钮上的字，输入框里打了一半的话留着不动 */
    const sendShortcut = (label: string) => {
        if (busyRef.current) return;
        setRecipeOpen(false);
        stickRef.current = "bottom";
        void run((signal, commit, onDelta) => generateMixReply(sessionId, label, signal, commit, onDelta, { shortcut: label }), { send: true });
    };

    /** 发一条系统指令：只落库成一张卡、不生成，等下一次开口或续写时一起发给模型 */
    const sendInstruction = (text: string) => {
        const trimmed = text.trim();
        if (!trimmed || busyRef.current) return false;
        try {
            addMixInstruction(sessionId, trimmed);
        } catch (error) {
            onToast(error instanceof Error ? error.message : "发送失败");
            return false;
        }
        stickRef.current = "bottom";
        setSession(getMixSession(sessionId));
        return true;
    };

    /** 点一条存好的系统指令（指令模式输入栏上面那排）：接在框里已有的后面，另起一行，可以组合几条再发 */
    const pickQuickInstruction = (text: string) => {
        const head = input.trimEnd();
        const next = head ? `${head}\n${text}` : text;
        setInput(next);
        requestAnimationFrame(() => {
            const el = inputRef.current;
            if (!el) return;
            el.focus();
            el.setSelectionRange(next.length, next.length);
        });
    };

    const enterInstructionMode = () => {
        setShortcutPopOpen(false);
        setInstructionMode(true);
        requestAnimationFrame(() => inputRef.current?.focus());
    };

    const setShortcutsPinned = (on: boolean) => {
        const current = getMixSession(sessionId);
        if (!current) return;
        const next: MixSession = { ...current };
        if (on) next.shortcutsPinned = true;
        else delete next.shortcutsPinned;
        saveMixSession(next);
        setSession(getMixSession(sessionId));
    };

    const handleSend = () => {
        const text = input.trim();
        if (!text) return;
        if (instructionMode) {
            if (sendInstruction(text)) {
                setInput("");
                setInstructionMode(false);
            }
            return;
        }
        setInput("");
        // 一开口就把落点钉到底：用户那一轮要等落杯前钩子跑完才落库，
        // 这中间界面还是「没人开过口」的样子，不钉住就会被拽回扉页顶上
        stickRef.current = "bottom";
        void run((signal, commit, onDelta) => generateMixReply(sessionId, text, signal, commit, onDelta), { send: true, restore: text });
    };

    sayRef.current = (text: string) => {
        if (busyRef.current) return;
        stickRef.current = "bottom";
        void run((signal, commit, onDelta) => generateMixReply(sessionId, text, signal, commit, onDelta), { send: true });
    };

    const copyTurn = (turn: MixTurn) => copyText(turn.text);

    const copyText = (text: string) => {
        const done = () => onToast("已复制");
        if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(text).then(done, () => onToast("复制失败"));
            return;
        }
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); done(); } catch { onToast("复制失败"); }
        document.body.removeChild(ta);
    };

    const laterCount = (turnId: string) => {
        const idx = session.turns.findIndex((t) => t.id === turnId);
        return idx < 0 ? 0 : session.turns.length - idx - 1;
    };

    /**
     * 回溯到某一轮时机括能退到什么程度：
     * exact = 那一轮留着快照，精确退回；oldest = 比保留窗口还早，只能退到现存最早的那份；
     * none = 一份快照都没有（更新前的老对局），机括不动。
     * 后两种要在弹窗里说明白，别让玩家以为机括也跟着回到了当时。
     */
    const mechanismRewindKind = (turnId: string): "exact" | "oldest" | "none" => {
        const idx = session.turns.findIndex((t) => t.id === turnId);
        if (idx < 0) return "exact";
        if (session.turns.slice(0, idx + 1).some((t) => t.mechanismStore)) return "exact";
        return session.turns.some((t) => t.mechanismStore) ? "oldest" : "none";
    };

    /** 本局有没有机括：没有就别拿这段说明打扰玩家 */
    const hasMechanism = () => mixSlotEntries(session.recipe.slots, "mechanism")
        .some((e) => getMixMaterial(e.materialId)?.kind === "mechanism");

    const mechanismRewindHint = (turnId: string) => {
        if (!hasMechanism()) return null;
        const kind = mechanismRewindKind(turnId);
        if (kind === "exact") return null;
        return (
            <>
                <br />
                {kind === "oldest"
                    ? `机括存档仅保留最近 ${MIX_STORE_SNAPSHOT_TURNS} 轮，此轮已超出，机括数据将回退至现存最早的存档。`
                    : "此轮无机括存档，机括数据不会回退。"}
            </>
        );
    };

    /**
     * 保存这一条编辑会不会连带删掉后文。
     * 玩家发言：后面的回复是冲着旧发言写的，要删掉重新生成。
     * 角色回复：后面每一轮都能按原文重画时一条不删；重画不了才截断
     *（它们的记住的值与机括存储都是从这一轮累积算出来的，重算不了就只能作废）。
     */
    const editWillTruncate = (turnId: string) => {
        const idx = session.turns.findIndex((t) => t.id === turnId);
        if (idx < 0 || idx === session.turns.length - 1) return false;
        if (session.turns[idx].role === "system") return false;
        if (session.turns[idx].role === "user") return true;
        return !canReplayMixFrom(session, idx);
    };

    const doRewind = (turnId: string) => {
        try {
            truncateMixAfterTurn(sessionId, turnId);
            setSession(getMixSession(sessionId));
        } catch (error) {
            onToast(error instanceof Error ? error.message : "回溯失败");
        }
    };

    /** 某条消息前面那一条：删 / 重说角色回复时，留到它为止 */
    const turnBefore = (turnId: string) => {
        const idx = session.turns.findIndex((t) => t.id === turnId);
        return idx > 0 ? session.turns[idx - 1] : null;
    };

    /**
     * 重说。玩家这句：它之后的全删掉，按这句重新生成回复。
     * 角色这条：它和之后的全删掉，从前一条接着重新生成（前一条也是角色的，就是续写那种接法）。
     */
    const doRetell = (turnId: string) => {
        const target = session.turns.find((t) => t.id === turnId);
        if (!target) return;
        const keep = target.role === "user" ? target : turnBefore(turnId);
        if (!keep) return;
        try {
            truncateMixAfterTurn(sessionId, keep.id);
            setSession(getMixSession(sessionId));
        } catch (error) {
            onToast(error instanceof Error ? error.message : "重说失败");
            return;
        }
        stickRef.current = "bottom";
        // 留下来的最后一条是你的发言：按它生成；是角色回复或系统指令：接着往下写
        void run((signal, _commit, onDelta) => (keep.role === "user"
            ? regenerateMixTail(sessionId, signal, onDelta)
            : continueMix(sessionId, signal, onDelta)));
    };

    /** 确认过的重说：最后一条角色回复走原来的重说（换掉它本身），其余的按 doRetell 截断再生成 */
    const runRetell = (turnId: string) => {
        const target = session.turns.find((t) => t.id === turnId);
        if (!target) return;
        const isLast = session.turns[session.turns.length - 1]?.id === turnId;
        if (target.role === "assistant" && isLast) {
            stickRef.current = "bottom";
            void run((signal, _commit, onDelta) => rerollMixReply(sessionId, signal, onDelta));
            return;
        }
        doRetell(turnId);
    };

    /** 重说一律先弹窗问一句（长按菜单、输入栏上那颗都一样），手滑点到不至于把这轮冲掉 */
    const askRetell = (turnId: string) => {
        if (!session.turns.some((t) => t.id === turnId)) return;
        setConfirm({ type: "retell", turnId });
    };

    /**
     * 输入栏上面那颗「重说」：管最后一条。最后是角色回复就重说它（开场白不算）；
     * 最后是你的发言（上次没生成出来）就按这句重新生成。
     */
    const tailTurn = session.turns[session.turns.length - 1];
    /** 失败标记只在它挂的那条还是最后一条、而且没在生成时显示 */
    const failedTail = failure && !busy && tailTurn?.id === failure.turnId ? failure : null;

    /**
     * 失败那行的「重试」：最后一条是你的发言就按它重新生成，否则让角色接着往下写；
     * 「定制开场白」的局开场还没写出来（只有系统指令），重试就是再写一段开场
     */
    const retryFailure = () => {
        if (busyRef.current || !tailTurn) return;
        stickRef.current = "bottom";
        void run((signal, _commit, onDelta) => (canWriteOpening
            ? generateMixOpening(sessionId, signal, onDelta)
            : tailTurn.role === "user"
                ? regenerateMixTail(sessionId, signal, onDelta)
                : continueMix(sessionId, signal, onDelta)));
    };
    // 「定制开场白」开的局：开场还没写出来（停了 / 失败了），这颗键就是「再写一段开场」
    const canWriteOpening = session.openingIndex === MIX_OPENING_GENERATE && session.turns.every((t) => t.role === "system");
    const canQuickRetell = canWriteOpening
        || (Boolean(tailTurn) && tailTurn?.role !== "system" && (tailTurn?.role === "user" || session.turns.length > 1 || isMixGeneratedOpeningOnly(session)));
    const quickRetell = () => {
        if (busy || !canQuickRetell) return;
        if (canWriteOpening) {
            stickRef.current = "bottom";
            void run((signal, _commit, onDelta) => generateMixOpening(sessionId, signal, onDelta));
            return;
        }
        if (tailTurn) askRetell(tailTurn.id);
    };

    /** 删除这条（角色的、你的都一样）：它和之后的全删掉（中间抽掉一条，后面那些记住的值、机括存储就对不上了） */
    const doDelete = (turnId: string) => {
        const keep = turnBefore(turnId);
        if (keep) {
            doRewind(keep.id);
            return;
        }
        // 前面一条都没有：删的是开场白，整局回到空白
        try {
            clearMixTurns(sessionId);
            setSession(getMixSession(sessionId));
        } catch (error) {
            onToast(error instanceof Error ? error.message : "删除失败");
        }
    };

    const openTurnMenu = (turnId: string, clientX: number, clientY: number) => {
        if (busyRef.current) return;
        const rect = gameRef.current?.getBoundingClientRect();
        setTurnMenu({ turnId, x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) });
    };

    const cancelPress = () => {
        if (pressRef.current) window.clearTimeout(pressRef.current.timer);
        pressRef.current = null;
    };

    /** 长按（手指按住不动一会儿）或右键打开这条消息的菜单；按在按钮、链接、卡片框里的不算 */
    const pressHandlers = (turnId: string) => ({
        onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
            cancelPress();
            if (busyRef.current || (event.pointerType === "mouse" && event.button !== 0)) return;
            if ((event.target as HTMLElement).closest("button, a, input, textarea, select, iframe, .mix-ticket-wrap, .mix-trusted-turn, .mix-summary-fold, .mix-think")) return;
            const { clientX, clientY } = event;
            pressRef.current = {
                x: clientX,
                y: clientY,
                timer: window.setTimeout(() => {
                    pressRef.current = null;
                    openTurnMenu(turnId, clientX, clientY);
                }, LONG_PRESS_MS),
            };
        },
        onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
            const press = pressRef.current;
            if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_SLOP) cancelPress();
        },
        onPointerUp: cancelPress,
        onPointerCancel: cancelPress,
        onPointerLeave: cancelPress,
        onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
            if ((event.target as HTMLElement).closest("a, input, textarea, iframe")) return;
            event.preventDefault();
            cancelPress();
            openTurnMenu(turnId, event.clientX, event.clientY);
        },
    });

    const turnMenuItems = (turnId: string): TurnMenuItem[] => {
        const idx = session.turns.findIndex((t) => t.id === turnId);
        const turn = session.turns[idx];
        if (!turn) return [];
        const isLast = idx === session.turns.length - 1;
        const copy: TurnMenuItem = { key: "copy", label: "复制", icon: <Copy size={17} />, onSelect: () => copyTurn(turn) };
        const edit: TurnMenuItem = { key: "edit", label: "编辑", icon: <Pencil size={17} />, onSelect: () => setEditing({ id: turn.id, draft: mixTurnRawText(turn) }) };
        const retell: TurnMenuItem = { key: "retell", label: "重说", icon: <RotateCcw size={17} />, onSelect: () => askRetell(turn.id) };
        const del: TurnMenuItem = { key: "delete", label: "删除", icon: <Trash2 size={17} />, danger: true, onSelect: () => setConfirm({ type: "delete", turnId: turn.id }) };
        const cont: TurnMenuItem = {
            key: "continue",
            label: "续写",
            icon: <WandSparkles size={17} />,
            onSelect: () => {
                stickRef.current = "bottom";
                void run((signal, _commit, onDelta) => continueMix(sessionId, signal, onDelta));
            },
        };
        // 系统指令：删（只删这一张）/ 复制 / 编辑；排在最后时可以续写——不用开口，让角色照着指令接着写
        if (turn.role === "system") {
            return [del, copy, edit, ...(isLast ? [cont] : [])];
        }
        if (turn.role === "user") {
            // 删你这句 = 留到它前一条为止；它前面一条都没有（没开场白的第一句）就不给删
            return [
                ...(idx > 0 ? [del] : []),
                copy,
                ...(isLast ? [] : [{ key: "rewind", label: "回溯", icon: <History size={17} />, onSelect: () => setConfirm({ type: "rewind", turnId: turn.id }) }]),
                edit,
                retell,
            ];
        }
        // 开场白（第一条）能删（删了对局回到空白），不能重说——AI 写的那段除外；续写只接在最后一条后面
        const opening = idx === 0 && !(isLast && isMixGeneratedOpeningOnly(session));
        return [
            del,
            ...(opening ? [] : [retell]),
            copy,
            edit,
            ...(isLast ? [cont] : []),
        ];
    };

    const saveEdit = () => {
        if (!editing) return;
        const target = session.turns.find((t) => t.id === editing.id);
        setEditing(null);
        try {
            editMixTurn(sessionId, editing.id, editing.draft);
            setSession(getMixSession(sessionId));
        } catch (error) {
            onToast(error instanceof Error ? error.message : "保存失败");
            return;
        }
        // 编辑的是玩家发言：直接续生成新回复；编辑角色回复则到此为止
        if (target?.role === "user") {
            void run((signal, _commit, onDelta) => regenerateMixTail(sessionId, signal, onDelta));
            return;
        }
        // 编辑的是角色回复且本局带钩子机括：把新原文交给机括重新收数，不问、不弹窗。
        // 机括的标记行只有它自己的钩子认得，不重跑就会留在正文里裸奔；而"要不要重跑"
        // 从来不是玩家该决定的事——编辑完就该是编辑后的样子。
        // 回滚基准由引擎自己找（前一轮的快照），这里不做判断。
        if (target?.role === "assistant") doEditSync(editing.id);
    };

    const doEditSync = (turnId: string) => {
        void runMixEditSync(sessionId, turnId).then((mode) => {
            setSession(getMixSession(sessionId));
            // 追加要说一声：这一轮太旧、快照已不在，机括那儿会被记成两笔
            onToast(mode === "replayed" ? "已按编辑后的内容重跑这一轮及之后各轮。"
                : mode === "appended" ? "已重跑这一轮（这一轮太旧，重画不了后文，已截断）。"
                : "重跑失败，这一轮没有变化。");
        });
    };

    /**
     * 换料：改本局方案快照的槽位，下一轮装配时生效。
     * 生效条件仍然只在吧台改方案时设置，这里只管加进去和拿出来。
     */
    /**
     * 换装前给历史轮盖戳。小票/小剧场是「每轮存原文 + 渲染代码现取」，局中换件后
     * 新代码解析不了旧格式的原文——所以在换装这一刻，把还没盖过戳的旧轮标上
     * 现役件的 id，并把它的渲染皮快照进对局档案（retiredRender）。此后这些轮
     * 永远按当时的皮回放，旧件从酒柜删掉也不受影响；新轮不盖戳、跟当前件走。
     * 原地编辑材料不经过这里，「同一件改版全局换皮」的特性保留。
     */
    const stampRetiringSkin = (base: MixSession, kind: "ticket" | "encore"): MixSession => {
        const { entries } = resolveMixRecipeMaterials(base.recipe);
        const active = pickActiveMixMaterials(entries, buildMixConditionContext(base));
        const mats = (active[kind] ?? []).filter((m) => m.kind === kind);
        if (!mats.length) return base;
        // 老格式的轮（单块无归属、没盖过戳）这一刻盖上第一件的戳；多块格式的轮块自带归属，不用戳
        const first = mats[0];
        let touched = false;
        const turns = base.turns.map((t) => {
            if (t.role !== "assistant") return t;
            if (kind === "ticket") {
                if (t.ticketRaws?.length || !t.ticketRaw || t.ticketId) return t;
                touched = true;
                return { ...t, ticketId: first.id };
            }
            if (t.encoreRaws?.length || !t.encoreRaw || t.encoreId) return t;
            touched = true;
            return { ...t, encoreId: first.id };
        });
        // 只快照真被历史轮引用的件的皮——谁退役谁的旧轮都得有皮可回放，没被引用的不占档案
        const referenced = new Set<string>();
        for (const t of turns) {
            if (t.role !== "assistant") continue;
            const blocks = kind === "ticket" ? mixTurnTicketBlocks(t) : mixTurnEncoreBlocks(t);
            for (const block of blocks) {
                if (block.id) referenced.add(block.id);
            }
        }
        const retired: Record<string, string> = { ...base.retiredRender };
        let snapped = false;
        for (const mat of mats) {
            if (!referenced.has(mat.id)) continue;
            const html = kind === "ticket"
                ? (mat.kind === "ticket" ? mat.renderHtml?.trim() ?? "" : "")
                : (mat.kind === "encore" && mat.contract?.trim() ? mixEncoreRenderHtml(mat).trim() : "");
            if (!html) continue;
            retired[mat.id] = html;
            snapped = true;
        }
        if (!touched && !snapped) return base;
        return { ...base, turns: touched ? turns : base.turns, retiredRender: snapped ? retired : base.retiredRender };
    };

    /** 写回槽位；next 为空就把这一格清掉 */
    const writeSlot = (kind: MixMaterialKind, next: MixSlotEntry[]) => {
        const base = kind === "ticket" || kind === "encore" ? stampRetiringSkin(session, kind) : session;
        const slots = { ...base.recipe.slots };
        if (next.length) slots[kind] = next;
        else delete slots[kind];
        const updated: MixSession = { ...base, recipe: { ...base.recipe, slots }, updatedAt: Date.now() };
        saveMixSession(updated);
        setSession(getMixSession(sessionId));
    };

    /** 局内换材料：和吧台一样是「加进去 / 拿出来」，不是整格替换，免得一点就把叠好的几件压成一件 */
    const toggleSlotItem = (kind: MixMaterialKind, materialId: string) => {
        const entries = mixSlotEntries(session.recipe.slots, kind);
        const at = entries.findIndex((e) => e.materialId === materialId);
        if (at >= 0) {
            writeSlot(kind, entries.filter((_, i) => i !== at));
            onToast("已移出，下一轮生效。");
            return;
        }
        // 追加在末尾：叠放是按顺序依次生效的，新加的排在已有的后面；材料写了默认生效条件就带上
        const material = getMixMaterial(materialId);
        writeSlot(kind, [...entries, material ? mixEntryFor(material) : { materialId }]);
        onToast("已加入，下一轮生效。");
    };

    const clearSlot = (kind: MixMaterialKind) => {
        writeSlot(kind, []);
        setSlotPick(null);
        onToast("已清空这一格，下一轮生效。");
    };

    // 本局小票里勾了「记住」的项：叠层编辑器里变量条件的可选项。
    // 每次渲染现算——小票就几件，比为它多背一个 memo 依赖划算
    const slotVarNames: string[] = [];
    for (const entry of mixSlotEntries(session.recipe.slots, "ticket")) {
        const mat = getMixMaterial(entry.materialId);
        if (mat?.kind !== "ticket") continue;
        for (const item of mat.vars ?? []) {
            const name = item.name.trim();
            if (name && !slotVarNames.includes(name)) slotVarNames.push(name);
        }
    }

    /**
     * 按块取皮：块的供稿材料还在场就用它现在的皮（原地改版全局换皮的特性保留）；
     * 不在场了优先用对局档案里的退役快照，档案缺失（老数据）再找酒柜里同 id 的
     * 材料，都没有才退回这一格现役第一件的皮。没归属的块直接用第一件。
     */
    const blockSkin = (
        kind: "ticket" | "encore",
        id: string | undefined,
        actives: { id: string; html: string }[],
    ): string | undefined => {
        const fallback = actives[0]?.html;
        if (!id) return fallback;
        const live = actives.find((a) => a.id === id);
        if (live) return live.html;
        const archived = session.retiredRender?.[id];
        if (archived) return archived;
        const mat = getMixMaterial(id);
        if (kind === "ticket" && mat?.kind === "ticket") {
            // 材料还在但明说没皮（契约型无渲染）：这块不上屏，不硬套别件的皮
            return mat.renderHtml?.trim() ? mat.renderHtml : undefined;
        }
        if (kind === "encore" && mat?.kind === "encore") {
            const html = mixEncoreRenderHtml(mat).trim();
            return html || undefined;
        }
        // 材料已删又没快照的老轮：退回第一件的皮，至少有得看
        return fallback;
    };
    /**
     * 这一轮的块按原文定位，分成正文前 / 正文后两组。原文里找不到的块
     * （老数据、机括改过内容）退回老摆法：状态栏排在正文前最上面、小剧场排在正文后最下面。
     */
    const turnFrames = (turn: MixTurn): TurnFrames => {
        const tickets = mixTurnTicketBlocks(turn);
        const encores = mixTurnEncoreBlocks(turn);
        const places = placeMixBlocks(turn.rawText, tickets, encores);
        const all = [
            ...tickets.map((block, i) => ({
                frame: { key: `t${i}`, kind: "ticket" as const, html: blockSkin("ticket", block.id, assets.tickets) ?? "", raw: block.raw },
                place: places.tickets[i] ?? { before: true, order: -1e6 + i },
            })),
            ...encores.map((block, i) => ({
                frame: { key: `e${i}`, kind: "encore" as const, html: blockSkin("encore", block.id, assets.aiEncores) ?? "", raw: block.raw },
                place: places.encores[i] ?? { before: false, order: 1e9 + i },
            })),
        ].filter((item) => item.frame.html && item.frame.raw).sort((a, b) => a.place.order - b.place.order);
        const later = all.filter((item) => !item.place.before);
        return {
            before: all.filter((item) => item.place.before).map((item) => item.frame),
            inside: later.flatMap((item) => ("next" in item.place && item.place.next ? [{ frame: item.frame, next: item.place.next }] : [])),
            after: later.filter((item) => !("next" in item.place && item.place.next)).map((item) => item.frame),
        };
    };

    // 这一局的 API：单独选过、而且那条还在 = own；没选或被删了就跟独家特调 API 走（没配独家特调 API 就跟全局默认）
    const apiConfigs = loadApiConfigs();
    const ownApi = session.apiConfigId ? apiConfigs.find((c) => c.id === session.apiConfigId) : undefined;
    const globalApi = resolveMixApiConfig(null);
    const followLabel = loadMixDefaultApi() ? "跟随独家特调" : "跟随全局";
    const apiName = (config: { name?: string; provider?: string } | null | undefined) => config ? config.name || config.provider || "未命名" : "";

    const lastTurn = session.turns[session.turns.length - 1];

    /** 背景观感微调：背景透明（滑块往右封面越淡，最右只剩背景色；存的 mask 是它取反）与封面模糊，按局保存 */
    const [bgTuneOpen, setBgTuneOpen] = useState(false);
    const bgTune = session.bgTune ?? { mask: 0, blur: 0 };
    const setBgTune = (next: { mask: number; blur: number }) => {
        const updated: MixSession = { ...session, bgTune: next };
        saveMixSession(updated);
        setSession(updated);
    };
    const bgStyle: CSSProperties & Record<string, string> = {
        ...(customBg || assets.cover ? { backgroundImage: `url(${customBg || assets.cover})` } : {}),
        "--mix-bg-mask": String(Math.max(0, 1 - bgTune.mask / 100)),
        // 比默认还浓 = 再盖一层背景色（-40 → 0.4，-100 → 整个盖住，看不到封面）
        "--mix-bg-dim": String(Math.min(1, Math.max(0, -bgTune.mask) / 100)),
        "--mix-bg-blur": `${bgTune.blur}px`,
    };

    return (
        <div className="mix-game mix-garnish-scope" style={stateCssVars} ref={gameRef}>
            {/* 装饰是可分享材料里唯一直接进主文档的代码，注入前先收口到本画面 */}
            {assets.garnishCss ? <style>{scopeMixCss(assets.garnishCss)}</style> : null}
            <div className="mix-game-bg" style={bgStyle} />
            <div className="mix-game-header">
                <button type="button" className="mix-icon-btn" onClick={onBack} aria-label="返回"><ChevronLeft size={20} /></button>
                <div className="mix-game-title">{session.charName}</div>
                {slotGroups.header.map(({ material, layout }) => (
                    <button
                        key={material.id}
                        type="button"
                        className="mix-icon-btn mix-slot-btn"
                        data-on={dockOpen[material.id] ? "true" : undefined}
                        onClick={() => toggleDock(material.id)}
                        aria-label={material.name}
                        title={material.name}
                    >
                        {layout.icon || "◈"}
                    </button>
                ))}
                <button type="button" className="mix-icon-btn" onClick={() => setBgTuneOpen((v) => !v)} aria-label="背景观感" title="背景观感">
                    <Sun size={19} />
                </button>
                <button type="button" className="mix-icon-btn" onClick={() => setRecipeOpen(true)} disabled={busy} aria-label="修改方案" title="修改方案">
                    <MoreHorizontal size={20} />
                </button>
            </div>
            {bgTuneOpen ? (
                <>
                    <div className="mix-bgtune-mask" onClick={() => setBgTuneOpen(false)} />
                    <div className="mix-bgtune">
                        <label className="mix-bgtune-row">
                            <span>背景透明</span>
                            {/* 往右越浓、拉到最右只剩背景色；存的 mask 是取反的（老局的值照旧） */}
                            <input
                                type="range"
                                min={-100}
                                max={100}
                                step={1}
                                value={-bgTune.mask}
                                onChange={(e) => setBgTune({ ...bgTune, mask: -Number(e.target.value) })}
                            />
                        </label>
                        <label className="mix-bgtune-row">
                            <span>背景模糊</span>
                            <input
                                type="range"
                                min={0}
                                max={20}
                                step={1}
                                value={bgTune.blur}
                                onChange={(e) => setBgTune({ ...bgTune, blur: Number(e.target.value) })}
                            />
                        </label>
                        <button type="button" className="mix-bgtune-reset" onClick={() => setBgTune({ mask: 0, blur: 0 })}>恢复默认</button>
                    </div>
                </>
            ) : null}
            <StateBar state={session.state ?? {}} />
            {!panelsHidden && slotGroups.header.some(({ material }) => dockOpen[material.id]) ? (
                <div className="mix-dock-drop" data-from="header">
                    {slotGroups.header.filter(({ material }) => dockOpen[material.id]).map(({ material, layout }) => (
                        <MixMechanismInline
                            key={material.id}
                            materialId={material.id}
                            name={material.name}
                            html={material.panelHtml ?? ""}
                            state={session.state ?? {}}
                            store={session.mechanismStore?.[material.id] ?? {}}
                            plateDefault={layout.plate !== false}
                            onStore={handlePanelStore}
                            onState={handlePanelState}
                            onSay={handlePanelSay}
                            connectors={material.connectors}
                            onMark={handlePanelMark}
                            onDialogueButton={handleDialogueButton}
                            onToast={onToast}
                        />
                    ))}
                </div>
            ) : null}
            <div
                className="mix-game-scroll"
                ref={scrollRef}
                data-entering={entering ? "true" : undefined}
                onScroll={handleScroll}
                onWheel={markGesture}
                onTouchStart={markGesture}
                onTouchMove={markGesture}
                onPointerDown={markGesture}
            >
                {assets.canvasHtml ? (
                    <div className="mix-game-canvas">
                        <MixRichText text={assets.canvasHtml} />
                    </div>
                ) : null}
                {slotGroups["flow-top"].map(({ material, layout }) => (
                    <div className="mix-flow-panel" data-at="top" key={material.id}>
                        <MixMechanismInline
                            materialId={material.id}
                            name={material.name}
                            html={material.panelHtml ?? ""}
                            state={session.state ?? {}}
                            store={session.mechanismStore?.[material.id] ?? {}}
                            plateDefault={layout.plate !== false}
                            onStore={handlePanelStore}
                            onState={handlePanelState}
                            onSay={handlePanelSay}
                            connectors={material.connectors}
                            onMark={handlePanelMark}
                            onDialogueButton={handleDialogueButton}
                            onToast={onToast}
                        />
                    </div>
                ))}
                {hiddenTurnCount > 0 ? (
                    <button type="button" className="mix-load-more" onClick={loadMoreTurns}>
                        查看更早的 {Math.min(MIX_LOAD_MORE_TURNS, hiddenTurnCount)} 条 · 还有 {hiddenTurnCount} 条
                    </button>
                ) : null}
                {session.turns.slice(hiddenTurnCount).map((turn, offset) => {
                    const idx = hiddenTurnCount + offset;
                    // 长按（电脑上右键）出菜单：复制 / 回溯 / 编辑 / 重说 / 删除 / 续写，按的那条亮一下
                    const pressed = turnMenu?.turnId === turn.id ? "true" : undefined;
                    // data-mix-round：「上一轮 / 下一轮」的落点是你发出去的每一句（和剧情一样，开场白不算一轮，滚到顶就是它）
                    // 系统指令：一张卡，不算一轮（不当「上一轮 / 下一轮」的落点）
                    if (turn.role === "system") {
                        return (
                            <div className="mix-instruct-turn" data-turn-id={turn.id} key={turn.id}>
                                <div className="mix-instruct-card" data-pressed={pressed} {...pressHandlers(turn.id)}>
                                    <div className="mix-instruct-card-title"><SquareTerminal size={13} />系统指令</div>
                                    <div className="mix-instruct-card-text">{turn.text}</div>
                                </div>
                            </div>
                        );
                    }
                    return turn.role === "user" ? (
                        <div className="mix-user-turn" data-turn-id={turn.id} data-mix-round="true" data-failed={failedTail?.turnId === turn.id ? "true" : undefined} key={turn.id}>
                            {failedTail?.turnId === turn.id ? <span className="mix-fail-mark" aria-label="没调出来">!</span> : null}
                            <div className="mix-user-bubble" data-pressed={pressed} {...pressHandlers(turn.id)}>{turn.text}</div>
                        </div>
                    ) : (
                        <div className="mix-assistant-turn" key={turn.id} data-turn={turn.id} data-turn-id={turn.id} data-pressed={pressed} {...pressHandlers(turn.id)}>
                            <AssistantTurn turn={turn} frames={turnFrames(turn)} filterRules={assets.filterRules} state={turn.state} dialogue={dialogueFor(turn.id)} opening={idx === 0} />
                            {/* 信任模式机括的坑位：prose 拿这一轮的正文容器本身，turn 在正文下方给一块 */}
                            {trustedBase ? trustedMechanisms.map((material) => {
                                const shownText = applyMixFilterRules(turn.text, assets.filterRules, "display");
                                const store = session.mechanismStore?.[material.id] ?? {};
                                return (
                                    <div key={material.id} className="mix-trusted-turn">
                                        <MixTrustedSlot sessionId={sessionId} materialId={material.id} slot="prose" turnId={turn.id} text={shownText} index={idx} store={store} {...trustedBase}
                                            target={() => document.querySelector<HTMLElement>(`.mix-game [data-turn="${turn.id}"] .mix-prose`)} />
                                        <MixTrustedSlot sessionId={sessionId} materialId={material.id} slot="turn" turnId={turn.id} text={shownText} index={idx} store={store} {...trustedBase} />
                                    </div>
                                );
                            }) : null}
                        </div>
                    );
                })}
                {failedTail ? (() => {
                    // 失败那一行：挂在最后一条下面。最后一条是你的发言，感叹号已经画在气泡旁边；
                    // 不是（续写失败之类），感叹号就放在这行开头，整行靠左
                    // 写到一半断掉的（cut）：上面那条就是写出来的部分，这行写「没写完」，按钮是续写
                    const cut = Boolean(failedTail.cut);
                    const info = describeMixFailure(failedTail.message, cut);
                    const solo = tailTurn?.role !== "user";
                    return (
                        <div className="mix-fail-note" data-solo={solo ? "true" : undefined} data-cut={cut ? "true" : undefined}>
                            <div className="mix-fail-line">
                                {solo ? <span className="mix-fail-mark" aria-hidden="true">!</span> : null}
                                <span className="mix-fail-title">{cut ? "没写完" : "没调出来"}</span>
                                <span className="mix-fail-reason"> · {info.code ? `${info.code} ` : ""}{info.reason}</span>
                                <button type="button" className="mix-fail-act" data-act="retry" onClick={retryFailure}>{cut ? "续写" : "重试"}</button>
                                <button type="button" className="mix-fail-act" data-act="detail" onClick={() => setFailOpen((open) => !open)}>{failOpen ? "收起" : "看报错"}</button>
                            </div>
                            {failOpen ? (
                                <div className="mix-fail-raw">
                                    <pre>{failedTail.message}</pre>
                                    <button type="button" className="mix-fail-copy" onClick={() => copyText(failedTail.message)}><Copy size={12} />复制</button>
                                </div>
                            ) : null}
                        </div>
                    );
                })() : null}
                {busy ? (() => {
                    // 模型写在正文开头的 <think> 先拆出来，和接口单独回传的思维链并成一颗折叠条
                    const split = splitMixThinkStreaming(mixStreamText(live));
                    const thinking = [liveThink.trim(), split.think].filter(Boolean).join("\n\n");
                    // 流式过程中同样过一遍「仅显示」滤网，写出来的样子和落库后一致
                    const streamed = applyMixFilterRules(split.text, assets.filterRules, "display");
                    // 写到末尾的剧情摘要先不露出来，落库后再画成折叠条
                    const shown = streamed.includes("<summary>") ? stripMixSummaryStreaming(streamed) : streamed;
                    const dots = (
                        <div className="mix-game-thinking" aria-label="生成中">
                            <span /><span /><span />
                        </div>
                    );
                    if (!thinking && !shown) return dots;
                    return (
                        <div className="mix-live-turn">
                            <ThinkFold text={thinking} live={!shown} />
                            {shown ? <MixProseView text={shown} streaming /> : dots}
                        </div>
                    );
                })() : null}
                {trustedBase ? trustedMechanisms.map((material) => (
                    <MixTrustedSlot key={`b-${material.id}`} sessionId={sessionId} materialId={material.id} slot="bottom" store={session.mechanismStore?.[material.id] ?? {}} {...trustedBase} className="mix-trusted-slot mix-flow-panel" />
                )) : null}
                {slotGroups["flow-bottom"].map(({ material, layout }) => (
                    <div className="mix-flow-panel" data-at="bottom" key={material.id}>
                        <MixMechanismInline
                            materialId={material.id}
                            name={material.name}
                            html={material.panelHtml ?? ""}
                            state={session.state ?? {}}
                            store={session.mechanismStore?.[material.id] ?? {}}
                            plateDefault={layout.plate !== false}
                            onStore={handlePanelStore}
                            onState={handlePanelState}
                            onSay={handlePanelSay}
                            connectors={material.connectors}
                            onMark={handlePanelMark}
                            onDialogueButton={handleDialogueButton}
                            onToast={onToast}
                        />
                    </div>
                ))}
                {assets.encoreStatics.map((item) => (
                    <div className="mix-encore-inline" key={item.id}>
                        <MixRichText text={item.html} />
                    </div>
                ))}
            </div>
            {/* 无界面的机括：沙盒照常挂着、照常收对白事件，只是什么都不画 */}
            {slotGroups.hidden.length ? (
                <div hidden aria-hidden="true">
                    {slotGroups.hidden.map(({ material }) => (
                        <MixMechanismInline
                            key={material.id}
                            materialId={material.id}
                            name={material.name}
                            html={material.panelHtml ?? ""}
                            state={session.state ?? {}}
                            store={session.mechanismStore?.[material.id] ?? {}}
                            onStore={handlePanelStore}
                            onState={handlePanelState}
                            onSay={handlePanelSay}
                            connectors={material.connectors}
                            onMark={handlePanelMark}
                            onDialogueButton={handleDialogueButton}
                            onToast={onToast}
                        />
                    ))}
                </div>
            ) : null}
            {trustedBase && trustedMechanisms.length && !panelsHidden ? (
                <div className="mix-panel-layer" data-trusted="true">
                    {trustedMechanisms.map((material) => (
                        <MixTrustedSlot key={`f-${material.id}`} sessionId={sessionId} materialId={material.id} slot="float" store={session.mechanismStore?.[material.id] ?? {}} {...trustedBase} className="mix-trusted-float" />
                    ))}
                </div>
            ) : null}
            {slotGroups.float.length && !panelsHidden ? (
                <div className="mix-panel-layer">
                    {slotGroups.float.map(({ material, layout }) => (
                        <MixMechanismPanel
                            key={material.id}
                            materialId={material.id}
                            name={material.name}
                            layout={layout}
                            html={material.panelHtml ?? ""}
                            state={session.state ?? {}}
                            store={session.mechanismStore?.[material.id] ?? {}}
                            onStore={handlePanelStore}
                            onState={handlePanelState}
                            onSay={handlePanelSay}
                            connectors={material.connectors}
                            onMark={handlePanelMark}
                            onDialogueButton={handleDialogueButton}
                            onToast={onToast}
                            onBox={handlePanelBox}
                        />
                    ))}
                </div>
            ) : null}
            {/* 输入栏上面那排快捷键：重说最后一条、换这一局的 API。零高度的一行，键浮在正文最底下 */}
            <div className="mix-game-quickbar">
                <div className="mix-game-quickbar-inner">
                    <button type="button" className="mix-quick-chip" data-kind="retell" onClick={quickRetell} disabled={busy || !canQuickRetell}>
                        <RotateCcw size={13} />
                        <span>重说</span>
                    </button>
                    <button
                        type="button"
                        className="mix-quick-chip"
                        data-kind="api"
                        data-own={ownApi ? "true" : undefined}
                        onClick={() => setApiPickerOpen(true)}
                        disabled={busy}
                        title="这一局用哪个 API"
                    >
                        <span>{apiName(ownApi ?? globalApi) || "选 API"}</span>
                    </button>
                </div>
            </div>
            {!panelsHidden && [...slotGroups["inputbar-left"], ...slotGroups["inputbar-right"]].some(({ material }) => dockOpen[material.id]) ? (
                <div className="mix-dock-drop" data-from="input">
                    {[...slotGroups["inputbar-left"], ...slotGroups["inputbar-right"]].filter(({ material }) => dockOpen[material.id]).map(({ material, layout }) => (
                        <MixMechanismInline
                            key={material.id}
                            materialId={material.id}
                            name={material.name}
                            html={material.panelHtml ?? ""}
                            state={session.state ?? {}}
                            store={session.mechanismStore?.[material.id] ?? {}}
                            plateDefault={layout.plate !== false}
                            onStore={handlePanelStore}
                            onState={handlePanelState}
                            onSay={handlePanelSay}
                            connectors={material.connectors}
                            onMark={handlePanelMark}
                            onDialogueButton={handleDialogueButton}
                            onToast={onToast}
                        />
                    ))}
                </div>
            ) : null}
            {/* 右下角「上一轮 / 下一轮」：和剧情 App 同一个组件，滑动时出现、停下淡出；
                往回翻到收起的轮次，先展开更早的一批再跳 */}
            {session.turns.length > 1 ? (
                <StoryRoundJump
                    key={sessionId}
                    scrollRef={scrollRef}
                    revision={`${sessionId}:${hiddenTurnCount}:${session.turns.length}:${lastTurn?.id ?? ""}`}
                    hiddenHasRound={session.turns.slice(0, hiddenTurnCount).some((turn) => turn.role === "user")}
                    onLoadMore={loadMoreTurns}
                    roundSelector="[data-mix-round]"
                    composerSelector=".mix-game-inputbar"
                    className="mix-round-jump"
                    buttonClassName="mix-round-jump-btn"
                    flashClassName="mix-round-flash"
                    menuToggleClassName="mix-round-jump-menu-toggle"
                />
            ) : null}
            <div
                className="mix-game-inputbar"
                data-instruct={instructionMode ? "true" : undefined}
                data-idle={shortcutKeyShown && !busy ? "true" : undefined}
            >
                {/* 指令模式：输入栏顶上一行——「系统指令」、存好的几条（点了接进框里）、× 切回 */}
                {instructionMode ? (
                    <div className="mix-instruct-strip">
                        <span className="mix-instruct-strip-title"><SquareTerminal size={13} />系统指令</span>
                        <div className="mix-instruct-strip-chips">
                            {quickInstructions.length ? quickInstructions.map((text) => (
                                <button type="button" className="mix-shortcut-chip" key={text} onClick={() => pickQuickInstruction(text)}>
                                    <span>{text}</span>
                                </button>
                            )) : <span className="mix-instruct-strip-empty">常用的可以在修改方案里存</span>}
                        </div>
                        <button type="button" className="mix-instruct-strip-close" onClick={() => setInstructionMode(false)} aria-label="退出指令模式">
                            <X size={15} />
                        </button>
                    </div>
                ) : null}
                {slotGroups["inputbar-left"].map(({ material, layout }) => (
                    <button
                        key={material.id}
                        type="button"
                        className="mix-icon-btn mix-slot-btn"
                        data-on={dockOpen[material.id] ? "true" : undefined}
                        onClick={() => toggleDock(material.id)}
                        aria-label={material.name}
                        title={material.name}
                    >
                        {layout.icon || "◈"}
                    </button>
                ))}
                <textarea
                    ref={inputRef}
                    className="mix-game-input"
                    rows={1}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            handleSend();
                        }
                    }}
                    placeholder={busy ? "调制中…" : instructionMode ? "输入系统指令" : "说点什么…"}
                    disabled={busy}
                />
                {slotGroups["inputbar-right"].map(({ material, layout }) => (
                    <button
                        key={material.id}
                        type="button"
                        className="mix-icon-btn mix-slot-btn"
                        data-on={dockOpen[material.id] ? "true" : undefined}
                        onClick={() => toggleDock(material.id)}
                        aria-label={material.name}
                        title={material.name}
                    >
                        {layout.icon || "◈"}
                    </button>
                ))}
                {/* 闪电键和发送键两颗都在：默认样式按输入栏的 data-idle 只露一颗（空着露闪电、打字露发送）；
                    美化想让发送键常驻、把闪电挪到别处（比如画成宝箱），反过来写这两条就行 */}
                {!instructionMode ? (
                    <button
                        type="button"
                        ref={shortcutKeyRef}
                        className="mix-send-btn mix-shortcut-key"
                        data-on={shortcutPopOpen ? "true" : undefined}
                        onClick={() => setShortcutPopOpen((v) => !v)}
                        disabled={busy}
                        aria-label="快捷指令"
                        aria-expanded={shortcutPopOpen}
                    >
                        <Zap size={16} />
                    </button>
                ) : null}
                {/* 生成中发送键换成停止键（mix-stop-key，还带着 mix-send-btn 的样子）；这时输入栏不算空着，闪电让位 */}
                {busy ? (
                    <button type="button" className="mix-send-btn mix-stop-key" onClick={stopGeneration} aria-label="停止输出" title="停止输出">
                        <Square size={13} fill="currentColor" />
                    </button>
                ) : (
                    <button type="button" className="mix-send-btn" onClick={handleSend} disabled={!input.trim()} aria-label="发送">
                        <Send size={16} />
                    </button>
                )}
                {shortcutPopOpen ? (
                    <div className="mix-shortcut-pop" ref={shortcutPopRef} role="menu">
                        <button type="button" role="menuitem" className="mix-shortcut-chip" data-kind="instruction" onClick={enterInstructionMode}>
                            <SquareTerminal size={13} />
                            <span>系统指令…</span>
                        </button>
                        {/* 快捷指令都画出来，没开「输入栏常驻」的由默认样式藏掉（data-pinned）；
                            美化要把它们收进自己的入口，可以无视这个开关全部露出来，data-label 能按名字配图标 */}
                        {shortcuts.map((label) => (
                            <button
                                type="button"
                                role="menuitem"
                                className="mix-shortcut-chip"
                                data-kind="shortcut"
                                data-label={label}
                                data-pinned={session.shortcutsPinned ? "true" : undefined}
                                key={label}
                                onClick={() => { setShortcutPopOpen(false); sendShortcut(label); }}
                            >
                                <Zap size={13} />
                                <span>{label}</span>
                            </button>
                        ))}
                    </div>
                ) : null}
            </div>

            {apiPickerOpen ? (
                <AppApiPickerDialog
                    title="这一局用哪个 API"
                    skin={MIX_API_SKIN}
                    custom={{
                        selected: ownApi?.id,
                        inheritLabel: globalApi ? `${followLabel}：${apiName(globalApi)}` : followLabel,
                        onPick: (id) => {
                            patchMixSessionMeta(sessionId, { apiConfigId: id });
                            setSession(getMixSession(sessionId));
                        },
                    }}
                    onClose={() => setApiPickerOpen(false)}
                />
            ) : null}

            {/* 修改方案：换本局的槽位材料 */}
            {recipeOpen ? (
                <div className="mix-sheet-mask" onClick={() => setRecipeOpen(false)}>
                    <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="mix-sheet-head">
                            <div className="mix-sheet-title mix-sheet-title-row">
                                修改方案
                                <button
                                    type="button"
                                    className="mix-title-info"
                                    data-on={recipeNoteOpen ? "true" : undefined}
                                    aria-expanded={recipeNoteOpen}
                                    aria-label="修改方案说明"
                                    onClick={() => setRecipeNoteOpen((v) => !v)}
                                >
                                    <Info size={15} />
                                </button>
                            </div>
                            <button type="button" className="mix-icon-btn" onClick={() => setRecipeOpen(false)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body">
                            {recipeNoteOpen ? (
                                <div className="mix-struct-note mix-recipe-note">
                                    只改这一局，下一轮生成时生效，已写出的内容不变；不影响吧台里保存的方案。
                                    <br />
                                    下面的槽位左右滑动切换，点槽位整理材料、顺序与生效条件。
                                </div>
                            ) : null}
                            <button type="button" className="mix-api-row" onClick={() => setApiPickerOpen(true)}>
                                <span className="mix-api-row-label">本局 API</span>
                                <span className="mix-api-row-value" data-own={ownApi ? "true" : undefined}>
                                    {ownApi ? apiName(ownApi) : globalApi ? `${followLabel} · ${apiName(globalApi)}` : "还没有 API"}
                                </span>
                                <ChevronRight size={15} />
                            </button>
                            <button type="button" className="mix-api-row mix-memory-row" onClick={() => { setRecipeOpen(false); setMemoryOpen(true); }}>
                                <span className="mix-api-row-label">本局记忆</span>
                                <span className="mix-api-row-value" data-own={mixSessionMemoryOwn(session.id) ? "true" : undefined}>
                                    {describeMixMemory(session)}
                                </span>
                                <ChevronRight size={15} />
                            </button>
                            {/* 这一局的背景图：点整行选图，换掉角色卡封面；自己传过的右边多一个「恢复」 */}
                            <div className="mix-bg-row">
                                <button type="button" className="mix-api-row" onClick={() => bgFileRef.current?.click()}>
                                    <span className="mix-api-row-label">本局背景图</span>
                                    <span className="mix-api-row-value" data-own={customBg ? "true" : undefined}>
                                        {customBg ? "自己上传的 · 点换一张" : assets.cover ? "用角色卡封面 · 点上传" : "还没有 · 点上传"}
                                    </span>
                                    {customBg ? <img className="mix-bg-row-thumb" src={customBg} alt="" /> : <ImagePlus size={15} />}
                                </button>
                                {customBg ? (
                                    <button
                                        type="button"
                                        className="mix-dock-chip"
                                        onClick={() => { saveMixSessionBg(sessionId, null); setCustomBg(""); onToast("这一局换回角色卡封面了。"); }}
                                    >
                                        恢复
                                    </button>
                                ) : null}
                                <input
                                    ref={bgFileRef}
                                    type="file"
                                    accept="image/*"
                                    hidden
                                    onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        e.target.value = "";
                                        if (!file) return;
                                        readCoverFile(file, 1280)
                                            .then((dataUrl) => { saveMixSessionBg(sessionId, dataUrl); setCustomBg(dataUrl); })
                                            .catch(() => onToast("图片读取失败，换一张试试。"));
                                    }}
                                />
                            </div>
                            {/* 快捷指令：方案里设了「点快捷指令」条件的材料各出一颗，点了就发（气泡只显示按钮上的字）。
                                「输入栏常驻」开着时输入栏附近也摆一份，关着就只在这里 */}
                            <div className="mix-shortcut-box">
                                <div className="mix-shortcut-head">
                                    <span className="mix-api-row-label">快捷指令</span>
                                    <span className="mix-shortcut-pin">输入栏常驻</span>
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={Boolean(session.shortcutsPinned)}
                                        aria-label="快捷指令常驻在输入栏"
                                        className="mix-switch"
                                        data-on={session.shortcutsPinned ? "true" : undefined}
                                        onClick={() => setShortcutsPinned(!session.shortcutsPinned)}
                                    >
                                        <span />
                                    </button>
                                </div>
                                {shortcuts.length || quickInstructions.length ? (
                                    <div className="mix-shortcut-rows">
                                        {/* 一行一条：这局的快捷指令（⚡）在前，存好的系统指令在后；点整行就发 */}
                                        {shortcuts.map((label) => (
                                            <button type="button" className="mix-shortcut-row" key={label} disabled={busy} onClick={() => sendShortcut(label)}>
                                                <Zap size={14} />
                                                <span>{label}</span>
                                            </button>
                                        ))}
                                        {/* 存好的系统指令：点了直接发成一张指令卡；右边 × 从列表里删掉 */}
                                        {quickInstructions.map((text) => (
                                            <div className="mix-shortcut-row mix-instruct-row" key={`i:${text}`} data-disabled={busy ? "true" : undefined}>
                                                <button
                                                    type="button"
                                                    className="mix-instruct-row-send"
                                                    disabled={busy}
                                                    onClick={() => { if (sendInstruction(text)) setRecipeOpen(false); }}
                                                >
                                                    <SquareTerminal size={14} />
                                                    <span>{text}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    className="mix-instruct-row-del"
                                                    aria-label="删除这条存好的系统指令"
                                                    onClick={() => setQuickInstructions(saveMixQuickInstructions(quickInstructions.filter((item) => item !== text)))}
                                                >
                                                    <X size={14} />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <div className="mix-shortcut-empty">还没有快捷指令，在槽位的「什么时候出现」里选「点快捷指令」</div>
                                )}
                                {/* 写一条系统指令：存起来下次点，或者直接发 */}
                                <div className="mix-instruct-add">
                                    <textarea
                                        ref={instructDraftRef}
                                        className="mix-instruct-add-input"
                                        rows={1}
                                        value={instructDraft}
                                        placeholder="输入系统指令"
                                        onChange={(e) => setInstructDraft(e.target.value)}
                                    />
                                    <button
                                        type="button"
                                        className="mix-dock-chip"
                                        disabled={!instructDraft.trim()}
                                        onClick={() => {
                                            setQuickInstructions(saveMixQuickInstructions([...quickInstructions, instructDraft]));
                                            setInstructDraft("");
                                        }}
                                    >
                                        保存
                                    </button>
                                    <button
                                        type="button"
                                        className="mix-dock-chip"
                                        data-on="true"
                                        disabled={!instructDraft.trim() || busy}
                                        onClick={() => {
                                            if (!sendInstruction(instructDraft)) return;
                                            setInstructDraft("");
                                            setRecipeOpen(false);
                                        }}
                                    >
                                        发送
                                    </button>
                                </div>
                            </div>
                            <div className="mix-panel-ops">
                                {panels.length ? (
                                    <>
                                        <button type="button" className="mix-dock-chip" data-on={panelsHidden ? "true" : undefined} onClick={() => setPanelsHidden((v) => !v)}>
                                            {panelsHidden ? "显示机括界面" : "收起机括界面"}
                                        </button>
                                        <button type="button" className="mix-dock-chip" onClick={() => { resetPanelBoxes(); onToast("机括界面已归位。"); }}>
                                            界面归位
                                        </button>
                                    </>
                                ) : null}
                                {mixSlotEntries(session.recipe.slots, "filter").length ? (
                                    <button type="button" className="mix-dock-chip" disabled={busy} onClick={() => setConfirm({ type: "refilter" })}>
                                        对历史重跑滤网
                                    </button>
                                ) : null}
                            </div>
                            <div className="mix-wheel" ref={wheelRef} onScroll={handleWheelScroll}>
                                {MIX_SLOT_ORDER.map((kind) => {
                                    const stack = mixSlotEntries(session.recipe.slots, kind);
                                    const mat = stack[0] ? getMixMaterial(stack[0].materialId) : null;
                                    const extra = stack.length - 1;
                                    const locked = kind === "character";
                                    // 角色卡本局不可换，但原地编辑放行（与酒柜同一条准入线：
                                    // 官方出厂件、导入的别人的卡不给改）。引擎每轮从酒柜实时取卡，
                                    // 改完下一轮生效，「同一件改版全局换皮」照旧
                                    const charEditable = locked && mat ? !isMixBuiltinId(mat.id) && !mat.imported : false;
                                    return (
                                        <div
                                            className="mix-slot"
                                            data-filled={mat ? "true" : undefined}
                                            data-locked={locked && !charEditable ? "true" : undefined}
                                            key={kind}
                                            onClick={() => {
                                                if (!locked) { setSlotEdit(kind); return; }
                                                if (charEditable && mat) setMatEditor({ kind: "character", initial: mat });
                                                else if (mat) onToast("官方出厂件和导入的别人的角色卡不能编辑。");
                                            }}
                                        >
                                            <div className="mix-slot-kind">
                                                <b>{MIX_KIND_LABELS[kind]}</b>
                                                {locked ? <i>{charEditable ? "不可换 · 点击编辑" : "本局不可换"}</i> : <i>可留空</i>}
                                            </div>
                                            <div className="mix-slot-body">
                                                {mat ? (
                                                    <>
                                                        {mat.cover && mat.kind !== "persona" ? (
                                                            // eslint-disable-next-line @next/next/no-img-element
                                                            <img className="mix-slot-cover" src={mat.cover} alt={mat.name} />
                                                        ) : (
                                                            <div className="mix-slot-glyph"><MixKindAvatar kind={kind} avatar={mat.kind === "persona" ? mat.cover : undefined} size={34} avatarSize={96} /></div>
                                                        )}
                                                        <div className="mix-slot-name">{mat.name}{extra > 0 ? ` +${extra}` : ""}</div>
                                                        {mat.hook ? <div className="mix-slot-hook">{mat.hook}</div> : null}
                                                    </>
                                                ) : locked ? (
                                                    <>
                                                        <div className="mix-slot-glyph"><KindGlyph kind={kind} size={34} /></div>
                                                        <div className="mix-slot-name">{session.charName}</div>
                                                    </>
                                                ) : (
                                                    <>
                                                        <div className="mix-slot-plus"><Plus size={26} /></div>
                                                        <div className="mix-slot-empty-text">从酒柜里挑一件{MIX_KIND_LABELS[kind]}</div>
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                            <div className="mix-wheel-dots">
                                {MIX_SLOT_ORDER.map((kind, i) => (
                                    <span className="mix-wheel-dot" data-active={i === wheelIndex ? "true" : undefined} key={kind} />
                                ))}
                            </div>
                        </div>
                    </div>
                </div>
            ) : null}

            {/* 局内叠层编辑：与吧台同一套（排序 / 生效条件 / 移除），改动即存、下一轮生效 */}
            {slotEdit ? (
                <MixSlotEditor
                    kind={slotEdit}
                    entries={mixSlotEntries(session.recipe.slots, slotEdit)}
                    resolve={(id) => getMixMaterial(id)}
                    varNames={slotVarNames}
                    onChange={(next) => writeSlot(slotEdit, next)}
                    onPickMore={() => setSlotPick(slotEdit)}
                    onEdit={(material) => setMatEditor({ kind: material.kind, initial: material })}
                    onCreate={() => setMatEditor({ kind: slotEdit, slot: slotEdit })}
                    onClose={() => setSlotEdit(null)}
                />
            ) : null}

            {slotPick ? (
                <div className="mix-sheet-mask" onClick={() => setSlotPick(null)}>
                    <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="mix-sheet-head">
                            {slotPickFolder ? <button type="button" className="mix-icon-btn mix-folder-back" onClick={() => setSlotPickFolderId(null)} aria-label="返回"><ChevronLeft size={20} /></button> : null}
                            <div className="mix-sheet-title">
                                {slotPickFolder ? slotPickFolder.name : <>{MIX_KIND_LABELS[slotPick]} · 已放 {mixSlotEntries(session.recipe.slots, slotPick).length} 件</>}
                            </div>
                            <button type="button" className="mix-icon-btn" onClick={() => setMatEditor({ kind: slotPick, slot: slotPick })} aria-label={`自建一件${MIX_KIND_LABELS[slotPick]}`} title={`自建一件${MIX_KIND_LABELS[slotPick]}`}><Plus size={18} /></button>
                            <button type="button" className="mix-icon-btn" onClick={() => setSlotPick(null)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body" key={slotPickFolderId ?? "root"}>
                            <div className="mix-bar-hint">点一下加入或移出 · 叠了多件按从上到下的顺序依次生效</div>
                            <div className="mix-mat-list">
                                {!slotPickFolder && mixSlotEntries(session.recipe.slots, slotPick).length ? (
                                    <div className="mix-mat-row" onClick={() => clearSlot(slotPick)}>
                                        <div className="mix-mat-row-glyph"><X size={18} /></div>
                                        <div className="mix-mat-info">
                                            <div className="mix-mat-name"><span>不用这味 · 清空槽位</span></div>
                                        </div>
                                    </div>
                                ) : null}
                                {slotPickView.groups.map(({ folder, items }) => {
                                    const placed = items.filter((m) => mixSlotEntries(session.recipe.slots, slotPick).some((e) => e.materialId === m.id)).length;
                                    return <MixFolderRow folder={folder} names={items.map((m) => m.name)} badge={placed ? `已放 ${placed}` : undefined} onOpen={() => setSlotPickFolderId(folder.id)} key={folder.id} />;
                                })}
                                {slotPickView.items.map((m) => (
                                    <div className="mix-mat-row" data-kind={m.kind} onClick={() => toggleSlotItem(slotPick, m.id)} key={m.id}>
                                        <div className="mix-mat-row-glyph"><MixKindAvatar kind={m.kind} avatar={m.kind === "persona" ? m.cover : undefined} size={22} avatarSize={44} /></div>
                                        <div className="mix-mat-info">
                                            <div className="mix-mat-name">
                                                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{m.name}</span>
                                                {(() => {
                                                    const at = mixSlotEntries(session.recipe.slots, slotPick).findIndex((e: MixSlotEntry) => e.materialId === m.id);
                                                    // 叠了多件时标出它排第几，顺序就是生效顺序
                                                    return at >= 0 ? <span className="mix-mat-badge">已放{mixSlotEntries(session.recipe.slots, slotPick).length > 1 ? ` · 第 ${at + 1} 件` : ""}</span> : null;
                                                })()}
                                            </div>
                                            {m.hook ? <div className="mix-mat-hook">{m.hook}</div> : null}
                                        </div>
                                        {/* 与酒柜同一条准入线：官方出厂件、从酒材页拿来的别人的材料都不给编辑 */}
                                        {!isMixBuiltinId(m.id) && !m.imported ? (
                                            <button
                                                type="button"
                                                className="mix-icon-btn"
                                                style={{ flex: "0 0 auto", alignSelf: "center" }}
                                                onClick={(e) => { e.stopPropagation(); setMatEditor({ kind: m.kind, initial: m }); }}
                                                aria-label="编辑"
                                            >
                                                <Pencil size={15} />
                                            </button>
                                        ) : null}
                                    </div>
                                ))}
                                {!slotPickView.groups.length && !slotPickView.items.length ? (
                                    <div className="mix-comment-empty">酒柜里还没有{MIX_KIND_LABELS[slotPick]}——点右上角的「+」现场自建一件。</div>
                                ) : null}
                            </div>
                        </div>
                    </div>
                </div>
            ) : null}

            {memoryOpen ? (
                <MixMemorySheet
                    session={session}
                    onSummaryMemory={setSummaryMemory}
                    onOpenSummaries={() => { setMemoryOpen(false); setSummaryOpen(true); }}
                    onHistoryLimit={setHistoryLimit}
                    onToast={onToast}
                    onClose={() => setMemoryOpen(false)}
                />
            ) : null}

            {/* 剧情摘要：这一局每条 AI 回复一行，点开就地改；改的是那一轮正文里的 <summary> */}
            {summaryOpen ? (() => {
                const { short, raw } = mixShortTerm(session);
                const rows = listMixSummaryRows(session.turns, raw, short);
                const { shortOn, shortRounds } = resolveMixMemoryConfig(session.id);
                const close = () => { setSummaryOpen(false); setSummaryEdit(null); };
                const saveSummary = () => {
                    if (!summaryEdit) return;
                    try {
                        setSession(setMixTurnSummary(sessionId, summaryEdit.id, summaryEdit.draft));
                        setSummaryEdit(null);
                    } catch (err) {
                        onToast(err instanceof Error ? err.message : "保存失败。");
                    }
                };
                return (
                    <div className="mix-sheet-mask" onClick={close}>
                        <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                            <div className="mix-sheet-head">
                                <div className="mix-sheet-title">剧情摘要</div>
                                <button type="button" className="mix-icon-btn" onClick={close} aria-label="关闭"><X size={18} /></button>
                            </div>
                            <div className="mix-sheet-body">
                                <div className="mix-struct-note">
                                    {!session.summaryMemory ? "还没开：修改方案 → 本局记忆 → 剧情摘要。"
                                        : !session.historyLimit ? "回传原文不限，摘要先存着。"
                                        : `最近 ${session.historyLimit} 轮发原文，更早的只发摘要${shortOn ? `，${shortRounds} 轮以前的不发` : ""}。`}
                                </div>
                                <div className="mix-summary-list">
                                    {rows.map((row) => (
                                        <div className="mix-summary-row" key={row.turnId} data-window={row.inWindow ? "true" : undefined}>
                                            <div className="mix-summary-row-head">
                                                <span>{row.label}</span>
                                                <i>{row.inWindow ? "发原文" : row.inShort && row.summary ? "发摘要" : "不发"}</i>
                                            </div>
                                            {summaryEdit?.id === row.turnId ? (
                                                <>
                                                    <textarea
                                                        className="mix-textarea mix-summary-input"
                                                        value={summaryEdit.draft}
                                                        autoFocus
                                                        onChange={(e) => setSummaryEdit({ id: row.turnId, draft: e.target.value })}
                                                    />
                                                    <div className="mix-turn-edit-actions">
                                                        <button type="button" className="mix-dock-chip" onClick={() => setSummaryEdit(null)}>取消</button>
                                                        <button type="button" className="mix-dock-chip" data-on="true" onClick={saveSummary}>保存</button>
                                                    </div>
                                                </>
                                            ) : (
                                                <button
                                                    type="button"
                                                    className="mix-summary-row-text"
                                                    data-empty={row.summary ? undefined : "true"}
                                                    disabled={busy}
                                                    onClick={() => setSummaryEdit({ id: row.turnId, draft: row.summary })}
                                                >
                                                    {row.summary || "没有摘要，点这里补一条"}
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>
                    </div>
                );
            })() : null}

            {/* 局内材料编辑/新建：复用酒柜的创建弹窗。保存逻辑与酒柜同款——
                保留云端发布关联、机括改完收掉旧沙盒；从「+」新建的顺手放进那一格 */}
            {matEditor ? (
                <div className="mix-sheet-mask">
                    <div className="mix-sheet" style={{ maxHeight: "92%" }} onClick={(e) => e.stopPropagation()}>
                        <div className="mix-sheet-head">
                            <div className="mix-sheet-title">
                                {matEditor.initial ? "编辑" : "自建"}{MIX_KIND_LABELS[matEditor.kind]}
                                <MixGuideToggle open={matGuideOpen} onToggle={() => setMatGuideOpen((v) => !v)} />
                            </div>
                            <button type="button" className="mix-icon-btn" onClick={() => setMatEditor(null)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body">
                            <MixMaterialEditor
                                key={matEditor.initial?.id ?? "new"}
                                kind={matEditor.kind}
                                guideOpen={matGuideOpen}
                                initial={matEditor.initial}
                                onSave={(material) => {
                                    // 编辑器不经手发布记账字段，保存时从原件带回来，别把云端关联弄丢
                                    saveMixMaterial(matEditor.initial?.publishedId
                                        ? { ...material, publishedId: matEditor.initial.publishedId, publishedAt: matEditor.initial.publishedAt }
                                        : material);
                                    // 机括改完，正在跑的沙盒里还是老代码——收掉，下次调用重建
                                    if (material.kind === "mechanism") { disposeMixSandboxesForMaterial(material.id); disposeMixTrustedForMaterial(material.id); }
                                    if (matEditor.slot && !matEditor.initial) {
                                        // 在文件夹里点的「+」：新的也放在这个文件夹
                                        if (slotPickFolder) moveToMixFolder([material.id], slotPickFolder.id);
                                        // 从「+」现场新建的就是为这一格建的：保存即入格，排在已有的后面
                                        writeSlot(matEditor.slot, [...mixSlotEntries(session.recipe.slots, matEditor.slot), mixEntryFor(material)]);
                                        onToast(`「${material.name}」已入柜并放进本局，下一轮生效。`);
                                    } else {
                                        if (material.kind === "character" && material.id === mixSlotEntries(session.recipe.slots, "character")[0]?.materialId) {
                                            // 改的是本局这张角色卡：charName 快照要对齐——生成时的
                                            // meta 与机括钩子读的都是快照，不是酒柜里的实时卡；
                                            // 还没开口的局顺手把开场白换成新版（refreshMixOpening 自己判）
                                            const fresh = getMixSession(sessionId);
                                            const nextName = material.charName.trim() || material.name;
                                            if (fresh && nextName && nextName !== fresh.charName) saveMixSession({ ...fresh, charName: nextName });
                                            refreshMixOpening(sessionId);
                                        }
                                        setSession(getMixSession(sessionId));
                                        onToast(`「${material.name}」已更新，下一轮生效。`);
                                    }
                                    setMatEditor(null);
                                }}
                                onCancel={() => setMatEditor(null)}
                            />
                        </div>
                    </div>
                </div>
            ) : null}

            {/* 编辑消息：大弹窗，assistant 轮编辑的是含格式块的原始输出 */}
            {editing ? (() => {
                const editingTurn = session.turns.find((t) => t.id === editing.id);
                return (
                    <div className="mix-sheet-mask" ref={editMaskRef} onClick={() => setEditing(null)}>
                        <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                            <div className="mix-sheet-head">
                                <div className="mix-sheet-title">编辑消息</div>
                                <button type="button" className="mix-icon-btn" onClick={() => setEditing(null)} aria-label="关闭"><X size={18} /></button>
                            </div>
                            <div className="mix-sheet-body">
                                {editingTurn?.role === "assistant" ? (
                                    <div className="mix-struct-note">
                                        这里是这一轮的<b>原始输出</b>——[状态栏]/[小剧场] 块也在里面。
                                        模型输出掉了格式可以在这儿手动修，保存后会重新解析渲染。
                                    </div>
                                ) : null}
                                <textarea
                                    className="mix-textarea mix-edit-large"
                                    value={editing.draft}
                                    onChange={(e) => setEditing({ id: editing.id, draft: e.target.value })}
                                />
                                <div className="mix-turn-edit-actions">
                                    <button type="button" className="mix-pill-btn" data-tone="ghost" onClick={() => setEditing(null)}>取消</button>
                                    <button
                                        type="button"
                                        className="mix-pill-btn"
                                        onClick={() => {
                                            if (editWillTruncate(editing.id)) setConfirm({ type: "edit", turnId: editing.id });
                                            else saveEdit();
                                        }}
                                    >
                                        保存{editingTurn?.role === "user" ? "并重新生成" : ""}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                );
            })() : null}

            {confirm?.type === "refilter" ? (
                <MixConfirm
                    title="对历史重跑滤网？"
                    body={<>把本局每一条 AI 正文按当前生效的「进上下文」规则再洗一遍，存的和发回模型的历史都会改。<br />「仅显示」规则本来就对全部历史即时生效，不在此列。原始输出会保留，之后编辑看到的仍是模型原话。</>}
                    confirmText="重跑"
                    onCancel={() => setConfirm(null)}
                    onConfirm={() => {
                        setConfirm(null);
                        try {
                            const result = rerunMixFilters(sessionId);
                            setSession(getMixSession(sessionId));
                            if (!result.rules) onToast("当前方案里没有「进上下文」的滤网规则，历史没有改动。");
                            else if (!result.changed) onToast(`按 ${result.rules} 条规则重跑了 ${result.total} 条回复，没有需要改的。`);
                            else onToast(`按 ${result.rules} 条规则重跑了 ${result.total} 条回复，${result.changed} 条有改动。`);
                        } catch (error) {
                            onToast(error instanceof Error ? error.message : "重跑失败");
                        }
                    }}
                />
            ) : confirm ? (() => {
                const target = session.turns.find((t) => t.id === confirm.turnId);
                const later = laterCount(confirm.turnId);
                // 删除（谁的都一样）/ 重说角色回复：留到前一条为止，机括能退多少按前一条算
                const keepId = confirm.type === "delete" || target?.role === "assistant" ? turnBefore(confirm.turnId)?.id ?? confirm.turnId : confirm.turnId;
                const mine = target?.role === "user";
                const instruct = target?.role === "system";
                const copy = confirm.type === "rewind"
                    ? { title: "回溯到这条消息？", body: <>这条消息之后的 {later} 条内容将被删除。{mechanismRewindHint(confirm.turnId)}</>, ok: "回溯" }
                    : confirm.type === "delete" && instruct
                        ? { title: "删除这条系统指令？", body: <>只删这一条，前后的内容都不动。</>, ok: "删除" }
                    : confirm.type === "delete" && !mine && !turnBefore(confirm.turnId)
                        ? {
                            title: "删除开场白？",
                            body: <>{later ? `开场白和之后的 ${later} 条内容都会被删除，对局回到空白。` : "删掉后对局是空白的，直接发消息就能开始。"}{mechanismRewindHint(keepId)}</>,
                            ok: "删除",
                        }
                    : confirm.type === "delete"
                        ? {
                            title: mine ? "删除这句？" : "删除这条回复？",
                            body: <>{later ? `${mine ? "这句" : "这条回复"}和之后的 ${later} 条内容都会被删除。` : `${mine ? "这句" : "这条回复"}会被删除。`}{mechanismRewindHint(keepId)}</>,
                            ok: "删除",
                        }
                        : confirm.type === "retell"
                            ? {
                                title: "重说？",
                                body: mine
                                    ? <>{later ? `这句之后的 ${later} 条内容会被删除，按这句重新生成回复。` : "按这句重新生成回复。"}{mechanismRewindHint(keepId)}</>
                                    : <>{later ? `这条回复和之后的 ${later} 条内容会被删除，然后重新生成。` : "这条回复会被换掉，重新生成。"}{mechanismRewindHint(keepId)}</>,
                                ok: "重说",
                            }
                            : { title: "保存修改？", body: <>保存后，这条消息之后的 {later} 条内容将被删除{target?.role === "user" ? "，并重新生成回复" : ""}。</>, ok: "保存" };
                return (
                    <MixConfirm
                        title={copy.title}
                        body={copy.body}
                        confirmText={copy.ok}
                        tone="danger"
                        onCancel={() => setConfirm(null)}
                        onConfirm={() => {
                            const current = confirm;
                            setConfirm(null);
                            if (current.type === "rewind") doRewind(current.turnId);
                            else if (current.type === "delete" && instruct) {
                                try {
                                    deleteMixInstruction(sessionId, current.turnId);
                                    setSession(getMixSession(sessionId));
                                } catch (error) {
                                    onToast(error instanceof Error ? error.message : "删除失败");
                                }
                            }
                            else if (current.type === "delete") doDelete(current.turnId);
                            else if (current.type === "retell") runRetell(current.turnId);
                            else saveEdit();
                        }}
                    />
                );
            })() : null}
            {turnMenu ? (
                <TurnMenu
                    at={{ x: turnMenu.x, y: turnMenu.y }}
                    items={turnMenuItems(turnMenu.turnId)}
                    onClose={() => setTurnMenu(null)}
                />
            ) : null}

        </div>
    );
}
