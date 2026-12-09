"use client";

// 独家特调 · App 界面的自定义 CSS（吧台、酒柜、对局列表、对局画面……整个 App）。
// 和阅读/音乐那套一样：kv 里存一份日间的，夜间搭配走 nightSlotKeys.mixology；
// 对局里「外观」材料的 CSS 是配方自带的，管的是那一局的画面，和这里互不相干。

import { kvGet, kvRemove, kvSet, registerKvMigration } from "../kv-db";

const CUSTOM_CSS_KEY = "mixology-custom-css";
registerKvMigration(CUSTOM_CSS_KEY);

/** CSSSchemeBar 用来归类方案的 target 名 */
export const MIX_APP_CSS_SCHEME_TARGET = "mixology";
/** 保存后广播，App 里正在用的那份跟着换 */
export const MIX_APP_CSS_EVENT = "mixology-css-change";

export function loadMixAppCss(): string {
    if (typeof window === "undefined") return "";
    try {
        return kvGet(CUSTOM_CSS_KEY) || "";
    } catch {
        return "";
    }
}

export function saveMixAppCss(css: string): string {
    const trimmed = css.trim();
    if (typeof window === "undefined") return trimmed;
    try {
        if (trimmed) kvSet(CUSTOM_CSS_KEY, trimmed);
        else kvRemove(CUSTOM_CSS_KEY);
    } catch {
        // 写不进去就只在本次打开期间生效
    }
    window.dispatchEvent(new CustomEvent(MIX_APP_CSS_EVENT, { detail: trimmed }));
    return trimmed;
}

// ── 酒材 / 配方页开关 ──
// 这两页是联机分享广场（走官网的特调库 + 联机账号），自部署单机版接不上，
// 所以默认关着：底部导航不出这两页，分享、创作者资料、评论这些入口一起收起。
const HALL_ENABLED_KEY = "mixology-hall-enabled";
registerKvMigration(HALL_ENABLED_KEY);
/** 开关变了广播一下，App 壳层跟着收起 / 放出那两页 */
export const MIX_HALL_ENABLED_EVENT = "mixology-hall-enabled-change";

export function loadMixHallEnabled(): boolean {
    if (typeof window === "undefined") return false;
    try {
        return kvGet(HALL_ENABLED_KEY) === "1";
    } catch {
        return false;
    }
}

export function saveMixHallEnabled(enabled: boolean): void {
    if (typeof window === "undefined") return;
    try {
        if (enabled) kvSet(HALL_ENABLED_KEY, "1");
        else kvRemove(HALL_ENABLED_KEY);
    } catch {
        // 写不进去就只在本次打开期间生效
    }
    window.dispatchEvent(new CustomEvent(MIX_HALL_ENABLED_EVENT, { detail: enabled }));
}
