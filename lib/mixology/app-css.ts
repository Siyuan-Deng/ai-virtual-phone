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
