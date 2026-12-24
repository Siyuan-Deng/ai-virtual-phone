// lib/use-weixin-bridge.ts
// React hook：管理所有 WeChat Bot 的轮询生命周期 + 后台保活。

import { useEffect, useRef, useState, useCallback } from "react";
import { loadWeixinBots, loadKeepAlive, loadKeepAliveYield, type WeixinBotConfig } from "./weixin-storage";
import { runBotLoop } from "./weixin-bridge";
import { KEEP_ALIVE_DISPLAY_CHANGED_EVENT, latestChatCharacter, loadKeepAliveDisplay, msUntilNextRotation, resolveKeepAliveNowPlaying } from "./keep-alive-display";
import { OWN_MUSIC_STARTED_EVENT, reapplyNowPlayingPosition, setKeepAliveNowPlaying } from "./now-playing";
import { CHAT_MESSAGE_PUSHED_EVENT } from "./chat-storage";

export type BotRunStatus = {
    status: "running" | "stopped" | "error";
    message?: string;
};

// ⏸ 临时总开关：暂停微信 Bot 的 getupdates 长轮询，止血 Netlify compute
//（长轮询会全程占用函数时长）。仅停轮询，不影响后台保活（保活是通用功能）。
// 恢复功能：改回 false 重新部署。长期方案=用户电脑本地助手接管轮询。
const WEIXIN_BRIDGE_PAUSED: boolean = true;

// 模块级状态：让设置页面也能读到
const _statusMap = new Map<string, BotRunStatus>();

export function getWeixinBotStatus(id: string): BotRunStatus {
    return _statusMap.get(id) ?? { status: "stopped" };
}

function broadcastStatus() {
    window.dispatchEvent(new CustomEvent("weixin-status-changed"));
}

// ── 保活：Wake Lock + 静音音频 ───────────────────────────────
let _wakeLock: WakeLockSentinel | null = null;
let _keepAliveAudio: HTMLAudioElement | null = null;

let _keepAliveWanted = false; // 标记：想要保活但还没获得用户手势
let _suspendedForCall = false; // 标记：因语音/视频通话临时暂停了保活

// ── 让着别的 App 的音乐（设置 → 后台保活里的开关，默认关）────────
// iPhone 上「网页在后台活着」和「别的 App 放歌」占的是同一个位置：静音音频一播，别的 App 就停；
// 能一起放的那种（audioSession 的 ambient）一切到后台就被系统停掉，保不了活。网页也查不到别的 App
// 是不是在放歌，只知道自己被打断了。所以开关打开时：静音被系统停掉就记下来，之后回到前台、点屏幕
// 都不再重新播；声音回到 Float 这边（系统让它接着播、在 Float 里放歌、手动点重新保活）才接上。
/** 「让出去了」要跨刷新记着：让出去的网页在后台很容易被系统收掉，重新打开时不能又去抢。只跟这台设备有关，不进备份 */
const YIELDED_KEY = "weixin_keepalive_yielded_v1";
export const KEEP_ALIVE_YIELDED_CHANGED_EVENT = "keep-alive-yielded-changed";
let _yielded = readYielded();
let _silentRunning = false; // 静音正在播；自己停的会先改成 false，剩下的就是被系统停的

function readYielded(): boolean {
    if (typeof window === "undefined") return false;
    try { return window.localStorage.getItem(YIELDED_KEY) === "1"; } catch { return false; }
}

function setYielded(yielded: boolean): void {
    if (_yielded === yielded) return;
    _yielded = yielded;
    try {
        if (yielded) window.localStorage.setItem(YIELDED_KEY, "1");
        else window.localStorage.removeItem(YIELDED_KEY);
    } catch {}
    window.dispatchEvent(new Event(KEEP_ALIVE_YIELDED_CHANGED_EVENT));
}

/** 保活开着，但现在让给别的 App 了 */
export function isKeepAliveYielded(): boolean {
    return _yielded && loadKeepAliveYield() && loadKeepAlive();
}

/** 在 Float 里看带声音的视频，iPhone 也会把静音停掉，那不算别的 App */
function isOwnVideoPlaying(): boolean {
    return Array.from(document.querySelectorAll("video")).some((video) => !video.paused && !video.muted);
}

/** 静音停了、又不是自己停的：别的 App 开始出声了 */
function noteSilentPaused(): void {
    if (!_silentRunning || !_keepAliveAudio?.paused) return;
    _silentRunning = false;
    if (loadKeepAliveYield() && !isOwnVideoPlaying()) setYielded(true);
}

function noteSilentPlaying(): void {
    _silentRunning = true;
    setYielded(false);
}

/** 重新保活：手动点的，或者让歌的开关关掉了 */
export function reclaimKeepAlive(): void {
    setYielded(false);
    if (_keepAliveWanted && !_suspendedForCall) void startKeepAlive();
}

function ensureAudioCreated() {
    if (_keepAliveAudio) return;
    _keepAliveAudio = new Audio();
    // 生成 1 秒静音 WAV。采样率必须是 48kHz：iOS 的系统音频会话采样率跟着正在
    // 播放的媒体走，之前用 8kHz 会把整个会话拖到 8kHz，随后播放的 TTS 语音被压到
    // 4kHz 以下，听感发闷。48kHz 是手机硬件的原生采样率。单声道即可，双声道下
    // 交错写入的 ±1 会退化成左右声道各自的直流，反而失去"有能量"的意义。
    const sampleRate = 48000;
    const samples = sampleRate;
    const buf = new ArrayBuffer(44 + samples * 2);
    const view = new DataView(buf);
    const writeStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + samples * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, samples * 2, true);
    // ±1 LSB 微噪声（约 -90dB，不可闻）：纯零波形会被 Chrome 判为"无声页面"，
    // 安卓后台 5 分钟后定时器被强节流（轮询延迟拉到分钟级）；有能量的音频
    // 可获得 "playing audio" 豁免。
    for (let i = 0; i < samples; i++) {
        view.setInt16(44 + i * 2, i % 2 === 0 ? 1 : -1, true);
    }
    const blob = new Blob([buf], { type: "audio/wav" });
    _keepAliveAudio.src = URL.createObjectURL(blob);
    _keepAliveAudio.loop = true;
    _keepAliveAudio.volume = 0.01;
    // 每循环一次（还有开始播的时候）Safari 会把锁屏进度拨回静音自己的时间，再把填的设回去
    _keepAliveAudio.addEventListener("seeked", reapplyNowPlayingPosition);
    _keepAliveAudio.addEventListener("playing", reapplyNowPlayingPosition);
    _keepAliveAudio.addEventListener("playing", noteSilentPlaying);
    _keepAliveAudio.addEventListener("pause", noteSilentPaused);
}

/** 锁屏、灵动岛上显示「后台保活」里设的那套。改了设置、切到后台时重新算一次
 *  （跟着角色的要换成最近聊天的那个）。没设过就是 null，照系统默认 */
function refreshLockScreen() {
    setKeepAliveNowPlaying(_keepAliveWanted ? resolveKeepAliveNowPlaying() : null);
}

function onVisibilityForLockScreen() {
    if (document.visibilityState === "hidden") refreshLockScreen();
}

/** 跟着角色：一换角色聊天就马上换，不用等切到后台 */
let _lockScreenCharacter: { name: string; avatar: string } | null = null;

function onChatMessageForLockScreen() {
    if (loadKeepAliveDisplay()?.mode !== "character") return;
    const character = latestChatCharacter();
    if (character?.name === _lockScreenCharacter?.name && character?.avatar === _lockScreenCharacter?.avatar) return;
    _lockScreenCharacter = character;
    refreshLockScreen();
}

/** 标题、副标题、封面放了好几个时，按「随机更换频率」到点重新算一次；选了不换就不用定时 */
let _rotationTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRotation() {
    if (_rotationTimer) clearTimeout(_rotationTimer);
    _rotationTimer = null;
    const wait = msUntilNextRotation();
    if (wait === null) return;
    _rotationTimer = setTimeout(() => {
        refreshLockScreen();
        scheduleRotation();
    }, wait);
}

/** 改了设置：马上换，频率变了定时也跟着重排 */
function onDisplaySettingsChanged() {
    refreshLockScreen();
    scheduleRotation();
}

function listenLockScreen(on: boolean) {
    window.removeEventListener(KEEP_ALIVE_DISPLAY_CHANGED_EVENT, onDisplaySettingsChanged);
    window.removeEventListener(CHAT_MESSAGE_PUSHED_EVENT, onChatMessageForLockScreen);
    window.removeEventListener(OWN_MUSIC_STARTED_EVENT, onOwnMusicStarted);
    document.removeEventListener("visibilitychange", onVisibilityForLockScreen);
    if (_rotationTimer) clearTimeout(_rotationTimer);
    _rotationTimer = null;
    _lockScreenCharacter = null;
    if (!on) return;
    window.addEventListener(KEEP_ALIVE_DISPLAY_CHANGED_EVENT, onDisplaySettingsChanged);
    window.addEventListener(CHAT_MESSAGE_PUSHED_EVENT, onChatMessageForLockScreen);
    window.addEventListener(OWN_MUSIC_STARTED_EVENT, onOwnMusicStarted);
    document.addEventListener("visibilitychange", onVisibilityForLockScreen);
    scheduleRotation();
}

/** 在 Float 里放歌：声音已经在这边了，别的 App 早停了，保活跟着接上 */
function onOwnMusicStarted() {
    if (_yielded) reclaimKeepAlive();
}

/** 用户触摸时尝试播放（浏览器要求音频必须在用户手势中启动） */
function onUserGesture() {
    if (!_keepAliveWanted || !_keepAliveAudio) return;
    if (_yielded && loadKeepAliveYield()) return;
    _keepAliveAudio.play().then(() => {
        // 成功了，移除监听
        document.removeEventListener("touchstart", onUserGesture, true);
        document.removeEventListener("click", onUserGesture, true);
    }).catch(() => {});
}

async function startKeepAlive() {
    _keepAliveWanted = true;

    // Wake Lock
    try {
        if ("wakeLock" in navigator) {
            _wakeLock = await navigator.wakeLock.request("screen");
            _wakeLock.addEventListener("release", () => { _wakeLock = null; });
        }
    } catch {}

    // 准备音频
    ensureAudioCreated();
    refreshLockScreen();
    listenLockScreen(true);

    if (loadKeepAliveYield()) {
        // 刚回到前台时，「被停掉了」的事件可能还没轮到，先看一眼
        noteSilentPaused();
        // 让出去了不抢；还在播的也不用再播一次
        if (_yielded || !_keepAliveAudio!.paused) return;
    }

    // 先尝试直接播放（如果之前已有用户手势则可以成功）
    _keepAliveAudio!.play().catch(() => {
        // 失败了：注册监听，等下一次用户触摸时播放
        document.addEventListener("touchstart", onUserGesture, { capture: true, once: false });
        document.addEventListener("click", onUserGesture, { capture: true, once: false });
    });
}

function stopKeepAlive() {
    _keepAliveWanted = false;
    _suspendedForCall = false;
    listenLockScreen(false);
    setKeepAliveNowPlaying(null);
    _wakeLock?.release().catch(() => {});
    _wakeLock = null;
    _silentRunning = false;
    if (_keepAliveAudio) {
        _keepAliveAudio.pause();
        _keepAliveAudio.currentTime = 0;
    }
    document.removeEventListener("touchstart", onUserGesture, true);
    document.removeEventListener("click", onUserGesture, true);
}

/**
 * Pause keep-alive for the duration of a voice/video call. Starting STT grabs
 * the mic and the OS audio focus, which would otherwise interrupt the looping
 * silent audio and leave it dead after the call. The call holds the mic + audio
 * session itself, so keep-alive is redundant meanwhile. No-op if keep-alive is off.
 */
export function suspendKeepAliveForCall() {
    if (!_keepAliveWanted) return;
    _suspendedForCall = true;
    _wakeLock?.release().catch(() => {});
    _wakeLock = null;
    _silentRunning = false;
    if (_keepAliveAudio) {
        try { _keepAliveAudio.pause(); } catch {}
    }
    document.removeEventListener("touchstart", onUserGesture, true);
    document.removeEventListener("click", onUserGesture, true);
}

/** Re-arm keep-alive after a call ends, unless the user turned it off meanwhile. */
export function resumeKeepAliveAfterCall() {
    if (!_suspendedForCall) return;
    _suspendedForCall = false;
    if (!_keepAliveWanted) return; // keep-alive was switched off during the call
    void startKeepAlive(); // re-acquires Wake Lock + replays the silent audio
}

export function useWeixinBridge() {
    const [bots, setBots] = useState<WeixinBotConfig[]>([]);
    const abortMap = useRef(new Map<string, AbortController>());

    // 初始加载 + 监听配置变更
    useEffect(() => {
        setBots(loadWeixinBots());
        const handler = () => setBots(loadWeixinBots());
        window.addEventListener("weixin-config-changed", handler);
        return () => window.removeEventListener("weixin-config-changed", handler);
    }, []);

    // 启动 bot（可复用：首次 + 回前台恢复）
    const startBot = useCallback((bot: WeixinBotConfig) => {
        if (WEIXIN_BRIDGE_PAUSED) {
            _statusMap.set(bot.id, { status: "stopped", message: "已暂停（为节省额度临时关闭，稍后恢复）" });
            broadcastStatus();
            return;
        }
        if (abortMap.current.has(bot.id)) return;

        const ctrl = new AbortController();
        abortMap.current.set(bot.id, ctrl);

        _statusMap.set(bot.id, { status: "running" });
        broadcastStatus();

        runBotLoop(
            bot,
            ctrl.signal,
            (status, message) => {
                _statusMap.set(bot.id, { status, message });
                broadcastStatus();
            },
        ).finally(() => {
            abortMap.current.delete(bot.id);
            if (!_statusMap.get(bot.id)?.message) {
                _statusMap.set(bot.id, { status: "stopped" });
                broadcastStatus();
            }
        });
    }, []);

    // 同步轮询 loop
    useEffect(() => {
        const activeBots = bots.filter(b => b.enabled && b.botToken.trim());

        for (const bot of activeBots) startBot(bot);

        // 停止已禁用或已删除的 bot
        for (const [id, ctrl] of abortMap.current) {
            if (!activeBots.find(b => b.id === id)) {
                ctrl.abort();
                _statusMap.set(id, { status: "stopped" });
            }
        }
        broadcastStatus();
    }, [bots, startBot]);

    // 保活管理：只要用户开启保活就启动，不依赖 Bot 是否启用。
    useEffect(() => {
        const shouldKeepAlive = loadKeepAlive();
        if (shouldKeepAlive) {
            startKeepAlive();
        } else {
            stopKeepAlive();
        }

        // 监听保活设置变更
        const onCfg = () => {
            const on = loadKeepAlive();
            if (on) startKeepAlive(); else { stopKeepAlive(); setYielded(false); } // 关掉再开就是重新保活
        };
        window.addEventListener("weixin-config-changed", onCfg);
        return () => {
            window.removeEventListener("weixin-config-changed", onCfg);
            stopKeepAlive();
        };
    }, []);

    // 回到前台：恢复被挂起的轮询 + 重新获取 Wake Lock
    useEffect(() => {
        const onVisibility = () => {
            if (document.visibilityState !== "visible") return;

            // 重启所有已停止（非错误）的 bot
            const activeBots = loadWeixinBots().filter(b => b.enabled && b.botToken.trim());
            for (const bot of activeBots) {
                if (!abortMap.current.has(bot.id)) {
                    startBot(bot);
                }
            }

            // Wake Lock 在 visibilitychange 时会自动释放，需重新获取
            if (loadKeepAlive()) {
                startKeepAlive();
            }
        };
        document.addEventListener("visibilitychange", onVisibility);
        return () => document.removeEventListener("visibilitychange", onVisibility);
    }, [startBot]);

    // 卸载时全部停止
    useEffect(() => {
        return () => {
            for (const ctrl of abortMap.current.values()) ctrl.abort();
        };
    }, []);
}
