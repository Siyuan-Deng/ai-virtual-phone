// lib/float-lyrics.ts — 悬浮球歌词的设置（开关、锁定、字号、颜色、停在哪）
import { kvGet, kvSet } from "./kv-db";

const STORAGE_KEY = "music-float-lyrics-v1";

export const FLOAT_LYRIC_COLORS = ["auto", "pink", "blue", "amber"] as const;
export type FloatLyricPreset = typeof FLOAT_LYRIC_COLORS[number];
/** custom：取色器里自己选的，颜色在 customColor */
export type FloatLyricColor = FloatLyricPreset | "custom";
export type FloatLyricSize = 0 | 1 | 2;

export type FloatLyricSettings = {
    on: boolean;
    /** 锁定：歌词那段点不到，点按穿过去 */
    locked: boolean;
    size: FloatLyricSize;
    color: FloatLyricColor;
    /** 上次自己选的颜色（#rrggbb）；换回别的圆点也留着 */
    customColor?: string;
    /** 上次停的位置 */
    side?: "left" | "right";
    y?: number;
};

export const DEFAULT_FLOAT_LYRIC_SETTINGS: FloatLyricSettings = { on: true, locked: false, size: 0, color: "auto" };

export function loadFloatLyricSettings(): FloatLyricSettings {
    try {
        const raw = kvGet(STORAGE_KEY);
        if (!raw) return DEFAULT_FLOAT_LYRIC_SETTINGS;
        const saved = JSON.parse(raw) as Partial<FloatLyricSettings>;
        const customColor = /^#[0-9a-f]{6}$/i.test(saved.customColor ?? "") ? saved.customColor : undefined;
        const known = saved.color === "custom" ? !!customColor : FLOAT_LYRIC_COLORS.includes(saved.color as FloatLyricPreset);
        return {
            on: saved.on !== false,
            locked: saved.locked === true,
            size: saved.size === 1 || saved.size === 2 ? saved.size : 0,
            color: known ? saved.color as FloatLyricColor : "auto",
            customColor,
            side: saved.side === "left" || saved.side === "right" ? saved.side : undefined,
            y: typeof saved.y === "number" && Number.isFinite(saved.y) ? saved.y : undefined,
        };
    } catch {
        return DEFAULT_FLOAT_LYRIC_SETTINGS;
    }
}

export function saveFloatLyricSettings(settings: FloatLyricSettings): void {
    try { kvSet(STORAGE_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
}
