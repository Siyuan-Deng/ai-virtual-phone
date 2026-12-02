"use client";

import { Plus } from "lucide-react";

/**
 * 正则 / 世界书 / 预设共用的「添加条目」：贴在页面底部不跟着列表滑。
 * 底栏和页面同色，上沿渐隐，列表滑到下面会被盖住；-mx-4 px-4 是为了铺满设置页 p-4 的宽度。
 */
export function StickyAddEntryBar({ onClick }: { onClick: () => void }) {
    return (
        <div
            className="sticky bottom-0 z-10 -mx-4 px-4 pt-5"
            style={{
                paddingBottom: "calc(12px + env(safe-area-inset-bottom, 0px))",
                background: "linear-gradient(to bottom, transparent, var(--c-page-body-bg) 20px)",
            }}
        >
            <button
                type="button"
                onClick={onClick}
                className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-[20px] bg-black px-4 text-xs font-bold text-white shadow-sm transition-all hover:bg-gray-800 hover:shadow-md active:scale-95 focus:outline-none"
            >
                <Plus size={15} strokeWidth={1.8} />
                添加条目
            </button>
        </div>
    );
}

/** 新建条目后把它滚到顶栏下面（page-body 的 padding-top 就是顶栏高度）；等一帧让新条目先渲染出来 */
export function scrollNewEntryBelowHeader(root: HTMLElement | null, swipeId: string) {
    window.setTimeout(() => {
        const scroller = root?.closest(".page-body") as HTMLElement | null;
        const row = root?.querySelector(`[data-swipe-id="${CSS.escape(swipeId)}"]`);
        if (!scroller || !row) return;
        const headerHeight = parseFloat(getComputedStyle(scroller).paddingTop) || 0;
        const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - headerHeight - 12;
        scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    }, 80);
}
