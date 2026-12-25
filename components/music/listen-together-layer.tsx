// components/music/listen-together-layer.tsx
// 「一起听」实时互动层：弹幕气泡 + 随机发言调度器 + 切歌投票 / 弹窗 / 冷却。
//
// 三条硬约束（改动时别破）：
// 1. 层整体 pointer-events: none，只有控制条 / 按钮 / 弹窗局部恢复 auto，
//    否则会把播放器整片区域的点击全吃掉。
// 2. 这里是聊天室：说过的话一直留着，能往上翻，最多留 50 条；换歌也不清，正聊着的话不会没了。
// 3. 切歌的打扰程度由「阈值 + 冷却 + 概率」三者共同控制，别只把概率调高就完事。
"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import type { MusicTrack } from "@/lib/music-storage";
import {
    addListenDuration,
    appendListenHistory,
    createBubble,
    decideListenSkip,
    generateListenComment,
    getRecentBubbleTexts,
    getListenHistory,
    loadListenSession,
    markCommentLine,
    markSkipDenied,
    markSkipWanted,
    markTrackListened,
    removeListenBubbles,
    resolveUserLabel,
    updateListenBubbleText,
    type ListenBubble,
    type ListenSession,
} from "@/lib/music-listen-together";
import { editMirroredBubble, mirrorListenBubble, mirrorListenEnd, removeMirroredBubbles } from "@/lib/music-listen-chat";
import { generateListenReply } from "@/lib/music-listen-reply";

// ── 节奏常量 ───────────────────────────────────────────
const MAX_BUBBLES = 50;               // 屏幕上最多留几条，和每首歌的历史一样多
const LONG_PRESS_MS = 500;            // 长按出菜单
const LONG_PRESS_MOVE = 10;           // 手指挪开这么多就是在滑，不算长按
const MENU_MARGIN = 8;                // 菜单离屏幕两边
const MENU_GAP = 12;                  // 菜单离手指
const MENU_MIN_TOP = 56;              // 再往上就进状态栏了，放到手指下面
const RETAP_GUARD_MS = 400;           // 刚点完发送，按钮就变成「获取回复」，连点的第二下不算
const HOLD_COMMENT_MS = 60_000;       // 刚发完还没要回复，这段时间 TA 不自己冒短评
const STICK_BOTTOM_PX = 60;           // 离底部这么近就算在看最新的，来新消息跟着往下
const SKIP_PROBABILITY = 0.22;        // 每次调度 tick 转去评估切歌的概率
const MIN_EVAL_PLAYED = 60;           // 至少播放 60 秒才评估（秒）
const AUTO_EVAL_GAP_MS = 45_000;      // 两次评估最小间隔
const DENY_COOLDOWN_MS = 3 * 60_000;  // 用户拒绝后的冷却
const AUTO_SKIP_DENY_LIMIT = 3;       // 同会话被拒满 3 次 → 停用自动提议（手动不受影响）
const SOFT_CONFIRM_TTL = 15_000;      // 单人「软确认」按钮存活时间

type Props = {
    track: MusicTrack;
    currentTime: number;
    isPlaying: boolean;
    onNext: () => void;
    onExit: () => void;
};

type SkipVote = { characterId: string; characterName: string; reason: string };

/** 还没回过的 user 消息：回复失败、停掉、或把那条回复删了，它们都还算没回。以前存的回复没记回的是哪几条，前面的都算回过 */
function unansweredOf(bubbles: ListenBubble[]): ListenBubble[] {
    const answered = new Set(bubbles.flatMap(bubble => bubble.replyTo ?? []));
    const lastOld = bubbles.map(bubble => bubble.kind !== "user" && !bubble.replyTo).lastIndexOf(true);
    return bubbles.filter((bubble, index) => bubble.kind === "user" && index > lastOld && !answered.has(bubble.id));
}

function copyText(text: string): void {
    const fallback = () => {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.cssText = "position:fixed;left:-9999px;opacity:0";
        document.body.appendChild(area);
        area.select();
        try { document.execCommand("copy"); } catch { /* 复制不了就算了 */ }
        area.remove();
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(fallback);
    else fallback();
}

function formatFailureDetail(value: unknown): string {
    const detail = value instanceof Error ? value.message : typeof value === "string" ? value : "";
    return detail.trim() || "请求未返回可用的错误信息。";
}

export default function ListenTogetherLayer({ track, currentTime, isPlaying, onNext, onExit }: Props) {
    const [session, setSession] = useState<ListenSession>(() => loadListenSession());
    const [characters] = useState<Character[]>(() => loadCharacters());
    const [bubbles, setBubbles] = useState<ListenBubble[]>(() => getListenHistory(track.id));
    const [pendingSkip, setPendingSkip] = useState<SkipVote | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [errorDetail, setErrorDetail] = useState<string | null>(null);
    const [showErrorDetail, setShowErrorDetail] = useState(false);
    const [busy, setBusy] = useState(false);
    const [softSkipId, setSoftSkipId] = useState<string | null>(null);
    const [talkTo, setTalkTo] = useState<string | null>(null);
    const [draft, setDraft] = useState("");
    const [replying, setReplying] = useState(false);
    const [menu, setMenu] = useState<{ bubble: ListenBubble; x: number; y: number } | null>(null);
    const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);

    // ── refs：调度器一律读 ref，避免闭包拿到旧值 ──
    const listRef = useRef<HTMLDivElement>(null);
    const atBottomRef = useRef(true);
    const softSkipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const speakingRef = useRef(false);
    const replyingRef = useRef(false);
    const replyAbortRef = useRef<AbortController | null>(null);
    const bubblesRef = useRef(bubbles);
    const draftRef = useRef("");
    const lastSentAtRef = useRef(0);
    const errorClosedRef = useRef(false);
    const pressRef = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
    const menuTapRef = useRef(false);
    bubblesRef.current = bubbles;
    draftRef.current = draft;
    const mountedRef = useRef(true);
    const lastEvalAtRef = useRef(0);
    const denyCountRef = useRef(0);
    const denyCooldownUntilRef = useRef(0);

    // idle：TA 自己冒短评失败的。关掉报错以后这种就不再弹，等下一次说成功了再说
    const reportFailure = useCallback((detail: string | undefined, idle = false) => {
        if (!mountedRef.current || (idle && errorClosedRef.current)) return;
        setError("TA 暂时没有接上这句话");
        setErrorDetail(detail || "模型没有返回可用内容。");
        setShowErrorDetail(false);
    }, []);

    const clearFailure = useCallback(() => {
        if (!mountedRef.current) return;
        errorClosedRef.current = false;
        setError(null);
        setErrorDetail(null);
        setShowErrorDetail(false);
    }, []);

    const trackRef = useRef(track);
    const currentTimeRef = useRef(currentTime);
    const pendingSkipRef = useRef<SkipVote | null>(null);
    trackRef.current = track;
    currentTimeRef.current = currentTime;
    pendingSkipRef.current = pendingSkip;

    const roster = useMemo(
        () => characters.filter(character => session.characterIds.includes(character.id)),
        [characters, session.characterIds],
    );
    const rosterRef = useRef<Character[]>(roster);
    const sessionRef = useRef(session);
    rosterRef.current = roster;
    sessionRef.current = session;

    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const pushBubble = useCallback((bubble: ListenBubble) => {
        if (bubble.kind === "user") atBottomRef.current = true; // 自己发的一定要看得到
        setBubbles(prev => [...prev, bubble].slice(-MAX_BUBBLES));
    }, []);

    /** 说了一条：开了同步先存进聊天，再写历史、放上屏幕。chatWith：存到谁的私聊 */
    const record = useCallback((said: ListenBubble, current: MusicTrack, chatWith: string) => {
        const chatMessageId = mirrorListenBubble(said, current, chatWith);
        const bubble = chatMessageId ? { ...said, chatMessageId } : said;
        appendListenHistory(current.id, bubble);
        if (mountedRef.current) pushBubble(bubble);
    }, [pushBubble]);

    // 有新消息就滚到底；正往上翻着看就不动
    useLayoutEffect(() => {
        const list = listRef.current;
        if (list && atBottomRef.current) list.scrollTop = list.scrollHeight;
    }, [bubbles, error, showErrorDetail]); // 报错条会把列表压矮，也要跟着滚

    useEffect(() => () => {
        if (softSkipTimerRef.current) clearTimeout(softSkipTimerRef.current);
        if (pressRef.current) clearTimeout(pressRef.current.timer);
    }, []);

    // ── 换歌：重置冷却、记「陪听过一次」──
    useEffect(() => {
        setPendingSkip(null);
        setSoftSkipId(null);
        lastEvalAtRef.current = 0;
        denyCountRef.current = 0;
        denyCooldownUntilRef.current = 0;
        if (!track.id) return;
        for (const character of rosterRef.current) markTrackListened(character.id, track.id);
        // 只跟歌走：换角色不该重置会话状态
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [track.id]);

    // ── 让某个角色说一句（写历史 + 记情绪）──
    // idle：TA 自己冒出来的短评。正在等 TA 回话时不说出来，不然会被当成回复
    const speak = useCallback(async (character: Character, idle = false): Promise<ListenBubble | null> => {
        const current = trackRef.current;
        const result = await generateListenComment({
            character,
            track: current,
            userLabel: resolveUserLabel(character.id),
            recentTexts: getRecentBubbleTexts(current.id),
        });
        if (idle && replyingRef.current) return null;
        if (!result.text) {
            reportFailure(result.error, idle);
            return null;
        }
        clearFailure();
        const bubble = createBubble(character, result.text, "comment");
        record(bubble, current, character.id);
        markCommentLine(character.id, current.id, result.text);
        return bubble;
    }, [clearFailure, record, reportFailure]);

    // 发送只管发，可以连着发几条；要 TA 回，输入框空着时点「获取回复」
    const sendMessage = () => {
        const text = draft.trim();
        if (!text) return;
        const userBubble: ListenBubble = {
            id: `lt_u_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            characterId: "__user__",
            characterName: "我",
            text,
            at: Date.now(),
            kind: "user",
        };
        setDraft("");
        lastSentAtRef.current = Date.now();
        record(userBubble, trackRef.current, talkTo ?? roster[0].id);
    };

    const getReply = () => {
        if (replyingRef.current || roster.length === 0 || Date.now() - lastSentAtRef.current < RETAP_GUARD_MS) return;
        void requestReply(roster.find(character => character.id === talkTo)
            ?? roster[Math.floor(Math.random() * roster.length)]);
    };

    const requestReply = async (target: Character) => {
        const current = trackRef.current;
        const asked = unansweredOf(bubblesRef.current);
        const askedIds = new Set(asked.map(bubble => bubble.id));
        const abort = new AbortController();
        replyAbortRef.current?.abort();
        replyAbortRef.current = abort;
        replyingRef.current = true;
        atBottomRef.current = true;
        setReplying(true);
        clearFailure();
        try {
            // 没有等着回的，就是让 TA 接着说
            const result = await generateListenReply({
                character: target,
                track: current,
                asked,
                earlier: bubblesRef.current.filter(bubble => !askedIds.has(bubble.id)),
                signal: abort.signal,
            });
            if (abort.signal.aborted) return;
            if (result.lines.length === 0) {
                reportFailure(result.error);
                return;
            }
            clearFailure();
            const replyId = `lt_r_${Date.now()}`;
            for (const line of result.lines) {
                record(createBubble(target, line, "comment", [...askedIds], replyId), current, target.id);
                markCommentLine(target.id, current.id, line);
            }
        } finally {
            // 等的时候又点了「重试以下」：后来那次还在等
            if (replyAbortRef.current === abort) {
                replyingRef.current = false;
                if (mountedRef.current) setReplying(false);
            }
        }
    };

    // ── 长按一条消息出菜单，和聊天 App 一样 ──
    const cancelPress = () => {
        if (pressRef.current) clearTimeout(pressRef.current.timer);
        pressRef.current = null;
    };
    const openMenu = (bubble: ListenBubble, x: number, y: number) => {
        cancelPress();
        menuTapRef.current = false;
        setMenu({ bubble, x, y });
    };
    /** 放在手指上方，上面放不下就放下面，不出屏幕 */
    const placeMenu = (element: HTMLDivElement | null) => {
        const box = element?.offsetParent?.getBoundingClientRect();
        if (!element || !box || !menu) return;
        const x = menu.x - box.left;
        const y = menu.y - box.top;
        const left = Math.max(MENU_MARGIN, Math.min(x - element.offsetWidth / 2, box.width - element.offsetWidth - MENU_MARGIN));
        const above = y - element.offsetHeight - MENU_GAP;
        const below = above < MENU_MIN_TOP;
        element.style.left = `${left}px`;
        element.style.top = `${below ? y + MENU_GAP : above}px`;
        element.style.setProperty("--lt-tip", `${Math.max(14, Math.min(x - left, element.offsetWidth - 14))}px`);
        element.toggleAttribute("data-below", below);
    };
    const removeBubbles = (removed: ListenBubble[]) => {
        const ids = new Set(removed.map(bubble => bubble.id));
        removeListenBubbles([...ids]);
        removeMirroredBubbles(removed);
        bubblesRef.current = bubblesRef.current.filter(bubble => !ids.has(bubble.id));
        setBubbles(prev => prev.filter(bubble => !ids.has(bubble.id)));
    };
    const fromHereDown = (bubble: ListenBubble) => bubblesRef.current.slice(bubblesRef.current.findIndex(item => item.id === bubble.id));
    /** 「重试以下」：这条和下面的删掉，还是 TA 重新说。一次回了几条的，从这次的第一条算起 */
    const retryFrom = (bubble: ListenBubble, speaker: Character) => {
        const first = bubble.replyId ? bubblesRef.current.find(item => item.replyId === bubble.replyId) : undefined;
        removeBubbles(fromHereDown(first ?? bubble));
        void requestReply(speaker);
    };
    const startPress = (event: React.PointerEvent, bubble: ListenBubble) => {
        cancelPress();
        if (event.pointerType === "mouse" && event.button !== 0) return;
        if ((event.target as Element).closest("button")) return;
        pressRef.current = { x: event.clientX, y: event.clientY, timer: setTimeout(() => openMenu(bubble, event.clientX, event.clientY), LONG_PRESS_MS) };
    };
    const movePress = (event: React.PointerEvent) => {
        const press = pressRef.current;
        if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_MOVE) cancelPress();
    };
    const saveEdit = () => {
        const text = editing?.text.trim();
        if (!editing || !text) return;
        updateListenBubbleText(editing.id, text);
        const edited = bubblesRef.current.find(bubble => bubble.id === editing.id);
        if (edited) editMirroredBubble(edited, text);
        setBubbles(prev => prev.map(bubble => bubble.id === editing.id ? { ...bubble, text } : bubble));
        setEditing(null);
    };

    // ── 手动「一起评」：串行触发全部角色，后面的能看到前面的（顺带验证接话）──
    const runAll = useCallback(async () => {
        if (speakingRef.current || roster.length === 0) return;
        speakingRef.current = true;
        setBusy(true);
        try {
            for (const character of roster) {
                if (!mountedRef.current) break;
                await speak(character);
            }
        } finally {
            speakingRef.current = false;
            if (mountedRef.current) setBusy(false);
        }
    }, [reportFailure, roster, speak]);

    // ── 切歌阈值：按人数动态 ──
    // 1 人=不弹窗，走弹幕内嵌「切歌」软确认；2 人=1 票即弹窗；3 人+=≥2 票或 ≥60%。
    const reachesConsensus = useCallback((votes: number, people: number): boolean => {
        if (people <= 1) return false;
        if (people === 2) return votes >= 1;
        return votes >= 2 || votes / people >= 0.6;
    }, []);

    const acceptSkip = useCallback(() => {
        setPendingSkip(null);
        setSoftSkipId(null);
        if (softSkipTimerRef.current) clearTimeout(softSkipTimerRef.current);
        onNext();
    }, [onNext]);

    const denySkip = useCallback((vote: SkipVote | null) => {
        setPendingSkip(null);
        setSoftSkipId(null);
        if (softSkipTimerRef.current) clearTimeout(softSkipTimerRef.current);
        denyCooldownUntilRef.current = Date.now() + DENY_COOLDOWN_MS;
        denyCountRef.current += 1;
        if (vote) markSkipDenied(vote.characterId, trackRef.current.id);
    }, []);

    const requestSkip = useCallback((vote: SkipVote) => {
        const current = trackRef.current;
        markSkipWanted(vote.characterId, current.id);
        const people = rosterRef.current.length;

        // 单人：不弹窗，弹幕里嵌一个「切歌」小按钮，15 秒没点就消失
        if (!reachesConsensus(1, people)) {
            const bubble = createBubble(
                { id: vote.characterId, name: vote.characterName },
                vote.reason || "这首听得有点腻了，换一首？",
                "skip",
            );
            record(bubble, current, vote.characterId);
            setSoftSkipId(bubble.id);
            if (softSkipTimerRef.current) clearTimeout(softSkipTimerRef.current);
            softSkipTimerRef.current = setTimeout(() => {
                if (mountedRef.current) setSoftSkipId(null);
            }, SOFT_CONFIRM_TTL);
            return;
        }
        // 多人：凑够票就弹窗
        setPendingSkip(vote);
    }, [reachesConsensus, record]);

    // ── 一次调度 tick ──
    const tickRef = useRef<() => Promise<void>>(async () => {});
    tickRef.current = async () => {
        if (!mountedRef.current || speakingRef.current || replyingRef.current) return;
        // 正在打字，或刚发完还没点「获取回复」：等我说完
        if (draftRef.current.trim()) return;
        if (Date.now() - lastSentAtRef.current < HOLD_COMMENT_MS && unansweredOf(bubblesRef.current).length > 0) return;
        const people = rosterRef.current;
        if (people.length === 0) return;

        const now = Date.now();
        const canAutoSkip = denyCountRef.current < AUTO_SKIP_DENY_LIMIT
            && now >= denyCooldownUntilRef.current
            && currentTimeRef.current >= MIN_EVAL_PLAYED
            && now - lastEvalAtRef.current >= AUTO_EVAL_GAP_MS
            && !pendingSkipRef.current;

        speakingRef.current = true;
        try {
            if (canAutoSkip && Math.random() < SKIP_PROBABILITY) {
                lastEvalAtRef.current = now;
                const character = people[Math.floor(Math.random() * people.length)];
                const decision = await decideListenSkip({
                    character,
                    track: trackRef.current,
                    userLabel: resolveUserLabel(character.id),
                    playedSeconds: currentTimeRef.current,
                    recentTexts: getRecentBubbleTexts(trackRef.current.id),
                });
                if (replyingRef.current) return;
                if (decision.error) reportFailure(decision.error, true);
                if (decision.skip && mountedRef.current && !pendingSkipRef.current) {
                    requestSkip({
                        characterId: character.id,
                        characterName: character.name || "角色",
                        reason: decision.reason,
                    });
                }
                return;
            }
            const character = people[Math.floor(Math.random() * people.length)];
            await speak(character, true);
        } finally {
            speakingRef.current = false;
        }
    };

    // ── 调度循环：暂停就停，恢复就接着跑 ──
    // 只累计实际播放的时间；每 15 秒写一次，避免频繁写 IndexedDB。
    useEffect(() => {
        if (!session.active || roster.length === 0 || !isPlaying) return;
        const timer = setInterval(() => addListenDuration(rosterRef.current.map(character => character.id), 15), 15_000);
        return () => clearInterval(timer);
    }, [session.active, roster.length, isPlaying]);

    useEffect(() => {
        if (!session.active || !session.autoTalk || roster.length === 0 || !isPlaying) return;
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const nextDelay = () => {
            const { intervalMin, intervalMax } = sessionRef.current;
            const span = Math.max(1, intervalMax - intervalMin);
            return (intervalMin + Math.random() * span) * 1000;
        };

        const loop = () => {
            timer = setTimeout(async () => {
                if (cancelled) return;
                try {
                    await tickRef.current();
                } finally {
                    if (!cancelled) loop();
                }
            }, nextDelay());
        };

        loop();
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
        };
    }, [session.active, session.autoTalk, session.intervalMin, session.intervalMax, roster.length, isPlaying]);

    const exit = useCallback(() => {
        setSession(prev => ({ ...prev, active: false }));
        mirrorListenEnd(rosterRef.current.map(character => character.id));
        onExit();
    }, [onExit]);

    if (!session.active || roster.length === 0) return null;

    const people = roster.length;
    const menuSpeaker = menu && menu.bubble.kind !== "user" ? characters.find(character => character.id === menu.bubble.characterId) : undefined;

    return (
        <div className="lt-layer">
            {/* 顶部状态条 */}
            <div className="lt-live-bar">
                <button className="lt-room-back" onClick={exit} aria-label="结束一起听并返回播放器">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
                </button>
                <span className="lt-live-dot" />
                <div className="lt-room-title"><b>一起听</b><span>{roster.map(character => character.name || "角色").join("、")}</span></div>
                <div className="lt-live-actions">
                    <button className="lt-live-btn" onClick={() => void runAll()} disabled={busy || replying}>
                        {busy ? "说话中" : "一起评"}
                    </button>
                    <button className="lt-live-btn" onClick={exit}>结束</button>
                </div>
            </div>

            {error && (
                <div className="lt-layer-error" role="status">
                    <span className="lt-error-summary">{error}</span>
                    {errorDetail && (
                        <button className="lt-error-detail-toggle" onClick={() => setShowErrorDetail(prev => !prev)} aria-expanded={showErrorDetail}>
                            {showErrorDetail ? "收起原因" : "查看原因"}
                        </button>
                    )}
                    <button className="lt-error-close" onClick={() => { clearFailure(); errorClosedRef.current = true; }} aria-label="关掉这条报错">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
                    </button>
                    {showErrorDetail && errorDetail && <div className="lt-error-detail">{formatFailureDetail(errorDetail)}</div>}
                </div>
            )}

            {/* 聊天记录 */}
            <div
                ref={listRef}
                className="lt-bubbles"
                onScroll={event => {
                    const list = event.currentTarget;
                    atBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < STICK_BOTTOM_PX;
                }}
            >
                {bubbles.map((bubble, index) => {
                    const character = roster.find(item => item.id === bubble.characterId);
                    const isSoft = bubble.id === softSkipId && bubble.kind === "skip";
                    const isUser = bubble.kind === "user";
                    const goesOn = Boolean(bubble.replyId) && bubbles[index - 1]?.replyId === bubble.replyId; // 连着发的，名字只写在第一条
                    return (
                        <div key={bubble.id} className="lt-bubble" {...(isUser ? { "data-user": "" } : {})}>
                            {!isUser && (
                                <span className="lt-bubble-avatar">
                                    {character?.avatar ? (
                                        <img src={character.avatar} alt="" />
                                    ) : (
                                        <span className="lt-bubble-avatar-text">{(bubble.characterName || "?").slice(0, 1)}</span>
                                    )}
                                </span>
                            )}
                            <div
                                className="lt-bubble-body"
                                onPointerDown={event => startPress(event, bubble)}
                                onPointerMove={movePress}
                                onPointerUp={cancelPress}
                                onPointerCancel={cancelPress}
                                onPointerLeave={cancelPress}
                                onContextMenu={event => { event.preventDefault(); openMenu(bubble, event.clientX, event.clientY); }}
                            >
                                {!goesOn && <div className="lt-bubble-name">{bubble.characterName}</div>}
                                <div className="lt-bubble-text">{bubble.text}</div>
                                {isSoft && (
                                    <button className="lt-bubble-skip" onClick={acceptSkip}>切歌</button>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* 1v1 对话输入区：多人时可先点头像指定对象 */}
            <div className="lt-chat-bar">
                {roster.length > 1 && (
                    <div className="lt-chat-who">
                        {roster.map(character => (
                            <button key={character.id} className="lt-chat-who-btn" {...(talkTo === character.id ? { "data-on": "" } : {})} onClick={() => setTalkTo(prev => prev === character.id ? null : character.id)} title={`跟${character.name || "角色"}说话`}>
                                {character.avatar ? <img src={character.avatar} alt="" /> : <span>{(character.name || "?").slice(0, 1)}</span>}
                            </button>
                        ))}
                    </div>
                )}
                <input className="lt-chat-input" value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); sendMessage(); } }} placeholder={replying ? "对方正在回…" : "说点什么…"} />
                {draft.trim() ? (
                    <button className="lt-chat-send" onClick={sendMessage}>发送</button>
                ) : replying ? (
                    <button className="lt-chat-send" onClick={() => replyAbortRef.current?.abort()} aria-label="停止" title="停止">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><rect x="9" y="9" width="6" height="6" rx="1" /></svg>
                    </button>
                ) : (
                    // 图标和聊天 App 的「触发回复」、「停止」一样
                    <button className="lt-chat-send" onClick={getReply} disabled={busy} aria-label="获取回复" title="获取回复">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.582a.5.5 0 0 1 0 .963L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
                            <path d="M20 3v4" /><path d="M22 5h-4" />
                        </svg>
                    </button>
                )}
            </div>

            {/* 长按菜单：样子和聊天 App 是同一套。松手那一下不算点外面，重新按下去才关 */}
            {menu && (
                <div className="lt-ctx-mask" onPointerDown={() => { menuTapRef.current = true; }} onClick={() => { if (menuTapRef.current) setMenu(null); }}>
                    <div className="ctx-menu" role="menu" ref={placeMenu}>
                        <div>
                            <button className="ctx-menu-btn" onClick={() => copyText(menu.bubble.text)}>复制</button>
                            <button className="ctx-menu-btn" onClick={() => setEditing({ id: menu.bubble.id, text: menu.bubble.text })}>编辑</button>
                            {menuSpeaker && !busy && (
                                <button className="ctx-menu-btn ctx-menu-btn-danger" onClick={() => retryFrom(menu.bubble, menuSpeaker)}>重试以下</button>
                            )}
                        </div>
                        <div>
                            <button className="ctx-menu-btn ctx-menu-btn-danger" onClick={() => removeBubbles([menu.bubble])}>删除</button>
                            <button className="ctx-menu-btn ctx-menu-btn-danger" onClick={() => removeBubbles(fromHereDown(menu.bubble))}>删除以下</button>
                        </div>
                        <div className="ctx-menu-triangle" />
                    </div>
                </div>
            )}

            {/* 编辑一条消息：点外面不关，免得改到一半没了 */}
            {editing && (
                <div className="lt-skip-modal lt-edit-modal">
                    <div className="lt-skip-card" role="dialog" aria-modal="true" aria-label="编辑消息">
                        <div className="lt-skip-title">编辑消息</div>
                        <textarea className="lt-edit-input" value={editing.text} onChange={event => setEditing({ ...editing, text: event.target.value })} />
                        <div className="lt-skip-actions">
                            <button className="lt-panel-btn" onClick={() => setEditing(null)}>取消</button>
                            <button className="lt-panel-btn lt-panel-btn-primary" onClick={saveEdit} disabled={!editing.text.trim()}>保存</button>
                        </div>
                    </div>
                </div>
            )}

            {/* 多人切歌弹窗 */}
            {pendingSkip && (
                <div className="lt-skip-modal" onClick={() => denySkip(pendingSkip)}>
                    <div className="lt-skip-card" onClick={event => event.stopPropagation()}>
                        <div className="lt-skip-title">{pendingSkip.characterName} 想换一首</div>
                        {pendingSkip.reason && <div className="lt-skip-reason">{pendingSkip.reason}</div>}
                        <div className="lt-skip-tip">{people} 人一起听，够票了才能换</div>
                        <div className="lt-skip-actions">
                            <button className="lt-panel-btn" onClick={() => denySkip(pendingSkip)}>继续听</button>
                            <button className="lt-panel-btn lt-panel-btn-primary" onClick={acceptSkip}>切歌</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
