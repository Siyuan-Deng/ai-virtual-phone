// 表情库：完整的标准 emoji（lib/emoji-data.ts），这台设备画不出来的新版本表情不显示。
// 判断方法：每一版 Emoji 拿一个代表表情在 canvas 上画两次（红色、蓝色各一次）——
// 彩色表情字形不吃填充色，两次一模一样；显示不了时画出来的是方框或者普通文字，会跟着变色。
// 新版本的组合表情（用 ZWJ 拼的）显示不了时会拆成几个并排，宽度明显变宽。
// 能画出来的最新一版就是支持到的版本；结果按浏览器 UA 记在本地，系统升级（UA 变了）会重测。

import { EMOJI_DATA_GROUPS, EMOJI_VERSION_TESTS } from "./emoji-data";

const SUPPORT_CACHE_KEY = "ai_phone_emoji_support_v1";
const CANVAS_SIZE = 32;
// 像素差小于这个算一样：Safari 的防指纹会给 canvas 读回加一点噪点
const PIXEL_TOLERANCE = 24;

let supportedVersion: number | null = null;

function detectSupportedVersion(): number {
    if (typeof document === "undefined") return Infinity;
    const canvas = document.createElement("canvas");
    canvas.width = CANVAS_SIZE;
    canvas.height = CANVAS_SIZE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return Infinity;
    ctx.font = `24px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    ctx.textBaseline = "top";
    const referenceWidth = ctx.measureText("😀").width;
    if (!referenceWidth) return Infinity;

    const paint = (emoji: string, color: string) => {
        ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
        ctx.fillStyle = color;
        ctx.fillText(emoji, 0, 0);
        return ctx.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE).data;
    };
    const canRender = (emoji: string) => {
        const width = ctx.measureText(emoji).width;
        if (!width || width > referenceWidth * 1.4) return false;
        const red = paint(emoji, "#f00");
        const blue = paint(emoji, "#00f");
        let painted = false;
        for (let i = 0; i < red.length; i += 4) {
            if (red[i + 3] > 32) painted = true;
            if (Math.abs(red[i] - blue[i]) > PIXEL_TOLERANCE
                || Math.abs(red[i + 1] - blue[i + 1]) > PIXEL_TOLERANCE
                || Math.abs(red[i + 2] - blue[i + 2]) > PIXEL_TOLERANCE) {
                return false;
            }
        }
        return painted;
    };

    // 最老的一版都画不出来 = 检测本身不可靠（canvas 被禁用之类），那就全部显示
    const oldest = EMOJI_VERSION_TESTS[EMOJI_VERSION_TESTS.length - 1];
    if (!oldest || !canRender(oldest[1])) return Infinity;
    for (const [version, emoji] of EMOJI_VERSION_TESTS) {
        if (canRender(emoji)) return version;
    }
    return Infinity;
}

/** 这台设备能显示到第几版 Emoji（检测不了就当全都能显示） */
export function getSupportedEmojiVersion(): number {
    if (supportedVersion !== null) return supportedVersion;
    if (typeof window === "undefined") return Infinity;
    const ua = navigator.userAgent;
    try {
        const saved = JSON.parse(localStorage.getItem(SUPPORT_CACHE_KEY) || "null") as { ua?: string; version?: number | null } | null;
        if (saved && saved.ua === ua) {
            supportedVersion = typeof saved.version === "number" ? saved.version : Infinity;
            return supportedVersion;
        }
    } catch {
        // 读不到缓存就重新检测
    }
    try {
        supportedVersion = detectSupportedVersion();
    } catch {
        supportedVersion = Infinity;
    }
    try {
        localStorage.setItem(SUPPORT_CACHE_KEY, JSON.stringify({ ua, version: Number.isFinite(supportedVersion) ? supportedVersion : null }));
    } catch {
        // 存不了也没关系，下次再测
    }
    return supportedVersion;
}

export type EmojiCategory = { name: string; emojis: string[] };

let categories: EmojiCategory[] | null = null;

/** 完整表情库按分组给出，去掉这台设备显示不了的 */
export function getEmojiCategories(): EmojiCategory[] {
    if (categories) return categories;
    const maxVersion = getSupportedEmojiVersion();
    categories = EMOJI_DATA_GROUPS.map((group) => {
        const emojis = group.emojis.split(" ");
        return {
            name: group.name,
            emojis: emojis.filter((_, index) => (group.versions[index] ?? 0) <= maxVersion),
        };
    });
    return categories;
}
