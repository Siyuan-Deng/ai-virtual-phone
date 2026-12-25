// components/music/music-float.tsx — 后台音乐悬浮球
// 半透明球可拖动，松手吸附边缘，静置半透明收进旁边（歌照放）；点球展开面板，球下方「关闭」才停歌。
// 放歌时歌词从球里伸出来（data-lyrics / data-extended）：点歌词开调节卡片，点音符还是原来的播放面板，暂停就收回球里。
// 原版还有顶部灵动岛样式，iPhone 自己的灵动岛已经显示正在播放（lib/now-playing），没搬。
"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMusicPlayerOptional, type MusicControlsValue } from "@/lib/music-context";
import type { MusicTrack } from "@/lib/music-storage";
import { hydrateKvDb } from "@/lib/kv-db";
import { estimateLyricProgress, findActiveLyricIndex, parseLyrics, toFloatLyricLines } from "@/lib/lyrics";
import {
    DEFAULT_FLOAT_LYRIC_SETTINGS, FLOAT_LYRIC_COLORS, loadFloatLyricSettings, saveFloatLyricSettings,
    type FloatLyricPreset, type FloatLyricSettings, type FloatLyricSize,
} from "@/lib/float-lyrics";

const DRAG_START_THRESHOLD = 6;
const EDGE_MARGIN = 10;
const DEFAULT_POS = { x: 320, y: 620 };
const ORB_SIZE = 46;
/** 歌词那段离条子外缘的距离，和 music.css 的 .music-lyric-lines 一致 */
const LYRIC_PAD = 18;
/** 长句两头淡出的宽度，和 music.css 的 [data-long] 一致 */
const LYRIC_FADE = 12;
/** 切歌的空档也算没在放，等一下再收，不然每换一首都收一次 */
const FOLD_DELAY = 700;

const COLOR_LABELS: Record<FloatLyricPreset, string> = { auto: "跟随页面", pink: "粉色", blue: "蓝色", amber: "琥珀色" };
const SIZE_LABELS = ["小", "中", "大"];
/** 还没自己选过时，取色器从这个颜色开始 */
const FIRST_CUSTOM_COLOR = "#a88be0";

/** 自己选的颜色直接写在元素上，盖过 music.css 里那几个固定的 */
function customLyricStyle(settings: FloatLyricSettings): React.CSSProperties | undefined {
    return settings.on && settings.color === "custom" ? { "--mf-lyric": settings.customColor } as React.CSSProperties : undefined;
}

/** 眼下要显示的两行。progress：第一行唱了多少，null = 不分唱没唱（歌名） */
type LyricView = { key: string; text: string; sub: string; progress: number | null };

/**
 * 悬浮条底下的页面是不是深色。美化多半只在自己那页里改颜色，条子在页面外面读不到，所以直接看底下那页的底色：
 * 只认铺满大半屏的底，气泡、卡片不算，滚动时不会跳来跳去。底是图片读不出颜色时，看现在是不是夜间。
 */
function isPageDark(float: HTMLElement, screen: HTMLElement): boolean {
    const box = screen.getBoundingClientRect();
    const own = float.getBoundingClientRect();
    for (const el of document.elementsFromPoint(box.left + box.width / 2, own.top + own.height / 2)) {
        if (!screen.contains(el) || el.closest(".music-float, .music-lyric-card")) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < box.width * 0.9 || rect.height < box.height * 0.5) continue;
        const parts = getComputedStyle(el).backgroundColor.match(/^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/);
        if (!parts || Number(parts[4] ?? 1) < 0.6) continue;
        return (Number(parts[1]) * 299 + Number(parts[2]) * 587 + Number(parts[3]) * 114) / 1000 < 118;
    }
    return document.documentElement.dataset.nightMode === "true";
}

function LockIcon({ open }: { open?: boolean }) {
    return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
            <rect x="5" y="11" width="14" height="9" rx="2.4" /><path d={open ? "M8 11V8a4 4 0 0 1 7.6-1.7" : "M8 11V8a4 4 0 0 1 8 0v3"} />
        </svg>
    );
}

/** 一行歌词：淡的底字上叠一层亮的，按进度露出来 */
function SungLine({ view, shift = 0 }: { view: LyricView; shift?: number }) {
    return (
        <span
            key={view.key}
            className="music-lyric-text"
            {...(view.progress === null ? { "data-plain": "" } : {})}
            style={shift ? { transform: `translateX(${-shift}px)` } : undefined}
        >
            <em>{view.text}</em>
            {view.progress !== null && (
                <b aria-hidden style={{ clipPath: `inset(-4px ${(1 - view.progress) * 100}% -4px 0)` }}>{view.text}</b>
            )}
        </span>
    );
}

/** 从球里伸出来的歌词。宽度跟着字走，超出屏幕的长句边唱边往左移 */
function LyricStrip({ view, size, extended, maxWidth }: {
    view: LyricView;
    size: FloatLyricSize;
    extended: boolean;
    maxWidth: number;
}) {
    const nowRef = useRef<HTMLDivElement>(null);
    const subRef = useRef<HTMLDivElement>(null);
    const [widths, setWidths] = useState({ now: 0, sub: 0 });

    useLayoutEffect(() => {
        const now = Math.ceil((nowRef.current?.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0);
        const sub = Math.ceil((subRef.current?.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0);
        setWidths(prev => prev.now === now && prev.sub === sub ? prev : { now, sub });
    }, [view.text, view.sub, size]);

    const width = Math.min(maxWidth, Math.max(widths.now, widths.sub));
    const long = widths.now > width;
    const shift = long ? (widths.now - width + LYRIC_FADE * 2) * (view.progress ?? 0) : 0;

    return (
        <div className="music-float-lyric" style={{ width: extended ? width + LYRIC_PAD : 0 }} aria-hidden={!extended}>
            <div className="music-lyric-lines" style={{ width }}>
                <div className="music-lyric-now" ref={nowRef} {...(long ? { "data-long": "" } : {})}>
                    <SungLine view={view} shift={shift} />
                </div>
                {view.sub && (
                    <div className="music-lyric-next" ref={subRef} {...(widths.sub > width ? { "data-long": "" } : {})}>
                        <span>{view.sub}</span>
                    </div>
                )}
            </div>
        </div>
    );
}

/** 点歌词展开的卡片：切歌、字号、颜色、锁定、关掉歌词 */
function LyricCard({ player, view, settings, dark, anchorY, onChange, onClose }: {
    player: MusicControlsValue;
    view: LyricView;
    settings: FloatLyricSettings;
    dark: boolean;
    anchorY: number;
    onChange: (patch: Partial<FloatLyricSettings>) => void;
    onClose: () => void;
}) {
    const cardRef = useRef<HTMLDivElement>(null);
    const [top, setTop] = useState<number | null>(null);

    useLayoutEffect(() => {
        const el = cardRef.current;
        const parent = el?.closest("[data-ui='phone-screen']") as HTMLElement | null;
        if (!el || !parent) return;
        const max = parent.clientHeight - el.offsetHeight - EDGE_MARGIN;
        setTop(Math.max(EDGE_MARGIN, Math.min(anchorY - el.offsetHeight / 2, max)));
    }, [anchorY, settings.size]);

    // 点卡片外面收起
    useEffect(() => {
        const handler = (e: PointerEvent) => {
            if (!cardRef.current?.contains(e.target as Node)) onClose();
        };
        document.addEventListener("pointerdown", handler);
        return () => document.removeEventListener("pointerdown", handler);
    }, [onClose]);

    return (
        <div
            ref={cardRef}
            className="music-lyric-card"
            {...(dark ? { "data-dark": "" } : {})}
            data-lyric-color={settings.color}
            data-lyric-size={settings.size}
            style={{ ...customLyricStyle(settings), top: top ?? anchorY, visibility: top === null ? "hidden" : undefined }}
        >
            <div className="music-lyric-card-lines" onClick={onClose}>
                <div className="music-lyric-now"><SungLine view={view} /></div>
                {view.sub && <div className="music-lyric-next"><span>{view.sub}</span></div>}
            </div>
            <div className="music-lyric-card-controls">
                <button type="button" aria-label="上一首" onClick={() => player.prev()}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" /></svg>
                </button>
                <button type="button" aria-label={player.isPlaying ? "暂停" : "播放"} onClick={() => player.togglePlay()}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                        <path d={player.isPlaying ? "M6 4h4v16H6zm8 0h4v16h-4z" : "M8 5v14l11-7z"} />
                    </svg>
                </button>
                <button type="button" aria-label="下一首" onClick={() => player.next()}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zm8.5 0h2V6h-2v12z" /></svg>
                </button>
                <button
                    type="button"
                    className="music-lyric-card-size"
                    aria-label={`字号：${SIZE_LABELS[settings.size]}`}
                    onClick={() => onChange({ size: ((settings.size + 1) % 3) as FloatLyricSize })}
                >
                    Aa
                </button>
                <span className="music-lyric-card-colors">
                    {FLOAT_LYRIC_COLORS.map(color => (
                        <button
                            key={color}
                            type="button"
                            className="music-lyric-card-color"
                            data-lyric-color={color}
                            {...(settings.color === color ? { "data-active": "" } : {})}
                            aria-label={COLOR_LABELS[color]}
                            aria-pressed={settings.color === color}
                            onClick={() => onChange({ color })}
                        />
                    ))}
                    {/* 自选颜色。取色器透明地盖在圆点上：iPhone 上只能手指直接点到它才会弹出来，用代码 click() 打不开 */}
                    <span
                        className="music-lyric-card-color"
                        data-lyric-color="custom"
                        {...(settings.color === "custom" ? { "data-active": "" } : {})}
                        style={settings.customColor ? { "--dot": settings.customColor } as React.CSSProperties : undefined}
                    >
                        <input
                            type="color"
                            aria-label="自选颜色"
                            value={settings.customColor ?? FIRST_CUSTOM_COLOR}
                            onClick={() => { if (settings.customColor) onChange({ color: "custom" }); }}
                            onChange={event => onChange({ color: "custom", customColor: event.target.value })}
                        />
                    </span>
                </span>
                <button type="button" aria-label="锁定歌词" onClick={() => { onChange({ locked: true }); onClose(); }}>
                    <LockIcon />
                </button>
                <button type="button" aria-label="关闭歌词" onClick={() => { onChange({ on: false }); onClose(); }}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
            </div>
        </div>
    );
}

function formatTime(sec: number): string {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
}

/** 点开悬浮球的面板：封面/歌名/进度条/播放控制 */
function IslandPanel({ player, track, lyrics, onLyricsChange, className, closeButton }: {
    player: MusicControlsValue & { currentTime: number };
    track: MusicTrack;
    lyrics: FloatLyricSettings;
    onLyricsChange: (patch: Partial<FloatLyricSettings>) => void;
    className?: string;
    closeButton?: React.ReactNode;
}) {
    const duration = player.duration || 0;
    const currentTime = player.currentTime || 0;
    const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;

    const handleSeek = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!player.duration) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        player.seek(ratio * player.duration);
    };

    return (
        <div className={`music-float-island${className ? ` ${className}` : ""}`}>
            <div className="music-float-island-top">
                <div
                    className="music-float-island-cover"
                    onClick={(e) => { e.stopPropagation(); player.openFullPlayer(); }}
                >
                    {track.coverUrl ? (
                        <img src={track.coverUrl} alt="" draggable={false} />
                    ) : (
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                            <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
                        </svg>
                    )}
                </div>
                <div className="music-float-island-info">
                    <div className="music-float-island-title">{track.title}</div>
                    <div className="music-float-island-artist">{track.artist}</div>
                </div>
                {closeButton}
                {!closeButton && (
                    <div className="music-float-island-wave" aria-hidden>
                        <span /><span /><span /><span />
                    </div>
                )}
            </div>

            <div className="music-float-island-progress-row">
                <span className="music-float-island-time">{formatTime(currentTime)}</span>
                <div className="music-float-progress" onPointerDown={handleSeek}>
                    <div className="music-float-progress-fill" style={{ width: `${progress * 100}%` }} />
                </div>
                <span className="music-float-island-time">-{formatTime(Math.max(0, duration - currentTime))}</span>
            </div>

            <div className="music-float-island-controls">
                {lyrics.on && lyrics.locked && (
                    <button
                        className="music-float-island-btn music-float-island-btn-unlock"
                        aria-label="解锁歌词"
                        onClick={(e) => { e.stopPropagation(); onLyricsChange({ locked: false }); }}
                    >
                        <LockIcon />
                    </button>
                )}
                <button className="music-float-island-btn" onClick={(e) => { e.stopPropagation(); player.prev(); }}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                    </svg>
                </button>
                <button className="music-float-island-btn music-float-island-btn-play" onClick={(e) => { e.stopPropagation(); player.togglePlay(); }}>
                    {player.isPlaying ? (
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M6 4h4v16H6zm8 0h4v16h-4z" />
                        </svg>
                    ) : (
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M8 5v14l11-7z" />
                        </svg>
                    )}
                </button>
                <button className="music-float-island-btn" onClick={(e) => { e.stopPropagation(); player.next(); }}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M6 18l8.5-6L6 6v12zm8.5 0h2V6h-2v12z" />
                    </svg>
                </button>
                <button
                    className="music-float-island-btn music-float-island-btn-lyrics"
                    aria-label="悬浮歌词"
                    aria-pressed={lyrics.on}
                    onClick={(e) => { e.stopPropagation(); onLyricsChange({ on: !lyrics.on, locked: false }); }}
                >
                    词
                </button>
            </div>
        </div>
    );
}


export default function MusicFloat({ hidden }: { hidden?: boolean }) {
    const player = useMusicPlayerOptional();
    const rootRef = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState(DEFAULT_POS);
    const [side, setSide] = useState<"left" | "right">("right"); // 吸附边
    const dragRef = useRef<{
        pointerId: number | null; active: boolean;
        startX: number; startY: number; origX: number; origY: number;
        moved: boolean; onLyric: boolean;
    }>({ pointerId: null, active: false, startX: 0, startY: 0, origX: 0, origY: 0, moved: false, onLyric: false });
    const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [dismissing, setDismissing] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [tucked, setTucked] = useState(false); // 贴边静置后半透明藏在旁边
    const tuckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // ── 歌词 ──
    const [lyrics, setLyrics] = useState<FloatLyricSettings>(DEFAULT_FLOAT_LYRIC_SETTINGS);
    const [cardOpen, setCardOpen] = useState(false);
    const [playingSteady, setPlayingSteady] = useState(false);
    const isPlaying = !!player?.isPlaying;
    const visible = !!player && !!player.currentTrack && !hidden && !player.floatDismissed;
    const lyricLines = useMemo(() => toFloatLyricLines(parseLyrics(player?.currentTrack?.lyrics)), [player?.currentTrack?.lyrics]);

    const changeLyrics = useCallback((patch: Partial<FloatLyricSettings>) => {
        setLyrics(prev => {
            const next = { ...prev, ...patch };
            saveFloatLyricSettings(next);
            return next;
        });
    }, []);
    const closeCard = useCallback(() => setCardOpen(false), []);

    useEffect(() => {
        if (isPlaying) { setPlayingSteady(true); return; }
        const timer = setTimeout(() => setPlayingSteady(false), FOLD_DELAY);
        return () => clearTimeout(timer);
    }, [isPlaying]);

    useEffect(() => { if (!visible) setCardOpen(false); }, [visible]);

    const extended = lyrics.on && playingSteady && !expanded && !cardOpen;

    /** 贴边静置 2.8s 后收进边缘；拖动/展开/点按时不收 */
    const armTuckTimer = useCallback(() => {
        if (tuckTimerRef.current) clearTimeout(tuckTimerRef.current);
        tuckTimerRef.current = setTimeout(() => setTucked(true), 2800);
    }, []);

    useEffect(() => {
        if (expanded || dragging || extended || cardOpen) {
            setTucked(false);
            if (tuckTimerRef.current) clearTimeout(tuckTimerRef.current);
            return;
        }
        armTuckTimer();
        return () => { if (tuckTimerRef.current) clearTimeout(tuckTimerRef.current); };
    }, [expanded, dragging, extended, cardOpen, pos, armTuckTimer]);

    /** 把球限制在屏幕内 */
    const clampPos = useCallback((x: number, y: number) => {
        const el = rootRef.current;
        const parent = el?.closest("[data-ui='phone-screen']") as HTMLElement | null;
        if (!el || !parent) return { x, y };
        return {
            x: Math.max(0, Math.min(x, parent.clientWidth - el.offsetWidth)),
            y: Math.max(0, Math.min(y, parent.clientHeight - el.offsetHeight)),
        };
    }, []);

    // 底下那页是深是浅：换页、切日夜、挪位置、换一句歌词时看一眼
    const [dark, setDark] = useState(false);
    const [pageTick, setPageTick] = useState(0);
    const lyricIdx = findActiveLyricIndex(lyricLines, player?.currentTime ?? 0);
    useEffect(() => {
        const screen = rootRef.current?.closest("[data-ui='phone-screen']");
        if (!visible || !lyrics.on || !screen) return;
        const observer = new MutationObserver(() => setPageTick(tick => tick + 1));
        observer.observe(screen, { attributes: true, attributeFilter: ["data-active-app"] });
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-night-mode", "data-look-set"] });
        return () => observer.disconnect();
    }, [visible, lyrics.on]);
    useEffect(() => {
        if (!visible || !lyrics.on || dragging) return;
        const check = () => {
            const el = rootRef.current;
            const screen = el?.closest("[data-ui='phone-screen']") as HTMLElement | null;
            if (el && screen) setDark(isPageDark(el, screen));
        };
        check();
        const timer = setTimeout(check, 450); // 换页动画走完再看一次
        return () => clearTimeout(timer);
    }, [visible, lyrics.on, dragging, expanded, cardOpen, pos, pageTick, lyricIdx]);

    /** 松手后吸附到最近的边，并记录吸附方向（决定面板展开方向） */
    const snapToEdge = useCallback((x: number, y: number) => {
        const el = rootRef.current;
        const parent = el?.closest("[data-ui='phone-screen']") as HTMLElement | null;
        if (!el || !parent) return { x, y, side: "right" as const };
        const pw = parent.clientWidth;
        const toLeft = x + el.offsetWidth / 2 < pw / 2;
        const snappedX = toLeft ? EDGE_MARGIN : pw - el.offsetWidth - EDGE_MARGIN;
        const next = clampPos(snappedX, y);
        return { ...next, side: (toLeft ? "left" : "right") as "left" | "right" };
    }, [clampPos]);

    // 读设置，球回到上次停的地方
    useEffect(() => {
        if (!visible) return;
        let cancelled = false;
        void hydrateKvDb().then(() => {
            if (cancelled) return;
            const saved = loadFloatLyricSettings();
            setLyrics(saved);
            const snapped = snapToEdge(saved.side === "left" ? 0 : Number.MAX_SAFE_INTEGER, saved.y ?? DEFAULT_POS.y);
            setSide(snapped.side);
            setPos({ x: snapped.x, y: snapped.y });
        });
        return () => { cancelled = true; };
    }, [visible, snapToEdge]);

    const dismissFloat = useCallback(() => {
        if (!player) return;
        if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
        setDismissing(true);
        dismissTimerRef.current = setTimeout(() => {
            player.stop();
            player.dismissFloat();
            setDismissing(false);
            setExpanded(false);
            dismissTimerRef.current = null;
        }, 220);
    }, [player]);

    useEffect(() => () => {
        if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
    }, []);

    const handlePointerDown = useCallback((e: React.PointerEvent) => {
        const target = e.target as HTMLElement;
        // 面板和关闭按钮里的交互不触发拖动
        if (cardOpen || target.closest("button") || target.closest(".music-float-island") || target.closest(".music-float-progress")) return;
        e.preventDefault();
        e.stopPropagation();
        setTucked(false); // 点按立刻唤醒
        if (!extended) armTuckTimer(); // 歌词伸出来时不收
        rootRef.current?.setPointerCapture?.(e.pointerId);
        dragRef.current = {
            pointerId: e.pointerId,
            active: true,
            startX: e.clientX, startY: e.clientY,
            origX: pos.x, origY: pos.y,
            moved: false,
            onLyric: !!target.closest(".music-float-lyric"),
        };
    }, [pos, armTuckTimer, cardOpen, extended]);

    const handlePointerMove = useCallback((e: React.PointerEvent) => {
        const d = dragRef.current;
        if (!d.active || d.pointerId !== e.pointerId) return;
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        if (Math.abs(dx) > DRAG_START_THRESHOLD || Math.abs(dy) > DRAG_START_THRESHOLD) d.moved = true;
        if (d.moved) {
            setDragging(true);
            setPos(clampPos(d.origX + dx, d.origY + dy));
            // 拖过屏幕中线就换边，歌词不会伸到屏幕外面
            setSide(snapToEdge(d.origX + dx, d.origY + dy).side);
        }
    }, [clampPos, snapToEdge]);

    const finishPointer = useCallback((e: React.PointerEvent) => {
        const d = dragRef.current;
        if (!d.active || d.pointerId !== e.pointerId) return;
        if (rootRef.current?.hasPointerCapture?.(e.pointerId)) {
            rootRef.current.releasePointerCapture(e.pointerId);
        }
        d.active = false;
        d.pointerId = null;
        setDragging(false);
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;

        if (d.moved) {
            const snapped = snapToEdge(d.origX + dx, d.origY + dy);
            setSide(snapped.side);
            setPos({ x: snapped.x, y: snapped.y });
            changeLyrics({ side: snapped.side, y: snapped.y });
            return;
        }

        if (d.onLyric) {
            setCardOpen(true);
            return;
        }

        if (player) {
            // 收进边缘时第一下点按只是唤醒，第二下才展开
            if (tucked) {
                setTucked(false);
                armTuckTimer();
                return;
            }
            setExpanded(prev => !prev);
        }
    }, [player, snapToEdge, tucked, armTuckTimer, changeLyrics]);

    if (!player || !player.currentTrack || hidden || player.floatDismissed) return null;

    const track = player.currentTrack;

    // 没有带时间的歌词、或者还没唱到第一句：显示歌名和歌手
    const line = lyricLines[lyricIdx];
    const lyricView: LyricView = line
        ? {
            key: `${track.id}:${lyricIdx}`,
            text: line.text,
            sub: line.sub ?? lyricLines[lyricIdx + 1]?.text ?? "",
            progress: estimateLyricProgress(lyricLines, lyricIdx, player.currentTime),
        }
        : { key: track.id, text: track.title, sub: track.artist, progress: null };
    const screenWidth = rootRef.current?.closest("[data-ui='phone-screen']")?.clientWidth ?? 390;
    const lyricMaxWidth = (side === "right" ? pos.x : screenWidth - pos.x - ORB_SIZE) - EDGE_MARGIN - LYRIC_PAD;

    const closeBtn = (
        <button
            type="button"
            className="music-float-close"
            onClick={(e) => { e.stopPropagation(); dismissFloat(); }}
            onPointerDown={(e) => e.stopPropagation()}
        >
            关闭
        </button>
    );

    return (
        <>
        <div
            ref={rootRef}
            className="music-float"
            data-side={side}
            {...(expanded ? { "data-expanded": "" } : {})}
            {...(dismissing ? { "data-dismissing": "" } : {})}
            {...(dragging ? { "data-dragging": "" } : {})}
            {...(tucked && !expanded ? { "data-tucked": "" } : {})}
            {...(player.isPlaying ? { "data-playing": "" } : {})}
            {...(lyrics.on ? { "data-lyrics": "", "data-lyric-color": lyrics.color, "data-lyric-size": lyrics.size } : {})}
            {...(extended ? { "data-extended": "" } : {})}
            {...(lyrics.on && dark ? { "data-dark": "" } : {})}
            {...(lyrics.locked ? { "data-locked": "" } : {})}
            {...(cardOpen ? { "data-card": "" } : {})}
            style={{ ...customLyricStyle(lyrics), left: pos.x, top: pos.y }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishPointer}
            onPointerCancel={finishPointer}
        >
            <div className="music-float-bar">
                {/* 歌词 */}
                {lyrics.on && (
                    <LyricStrip view={lyricView} size={lyrics.size} extended={extended} maxWidth={Math.max(0, lyricMaxWidth)} />
                )}

                {/* 悬浮球 */}
                <div className="music-float-orb">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
                    </svg>
                </div>
            </div>

            {/* 灵动岛面板 */}
            {expanded && <IslandPanel player={player} track={track} lyrics={lyrics} onLyricsChange={changeLyrics} />}

            {/* 关闭按钮：展开后出现 */}
            {expanded && closeBtn}
        </div>
        {cardOpen && (
            <LyricCard
                player={player}
                view={lyricView}
                settings={lyrics}
                dark={dark}
                anchorY={pos.y + ORB_SIZE / 2}
                onChange={changeLyrics}
                onClose={closeCard}
            />
        )}
        </>
    );
}
