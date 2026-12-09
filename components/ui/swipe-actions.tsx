"use client";

import { useRef, useState, type ReactNode } from "react";

// ── 微信式左滑操作 ──
// 横向快滑露出操作按钮；竖向滚动、长按拖动等手势不受影响。
// 一个列表共享一个 controller，保证同时只有一行处于展开状态。

const DEFAULT_ACTIONS_WIDTH = 248; // 四个 62px 按钮

interface SwipeGesture {
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    base: number;
    locked: boolean;
    offset: number;
    direction: "left" | "right" | null;
    left: boolean;
    right: boolean;
    onSwipeRight: (() => void) | null;
}

/**
 * squeeze：行不整行左移，而是从右边变窄露出按钮（行左边的名字留在原地，省略号截断）。
 * 窄的弹窗里用：整行左移会把名字整个推出去
 */
export function useSwipeActions(width = DEFAULT_ACTIONS_WIDTH, options?: { squeeze?: boolean }) {
    const squeeze = options?.squeeze === true;
    const [swipingId, setSwipingId] = useState<string | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);
    const gestureRef = useRef<SwipeGesture | null>(null);
    const suppressClickRef = useRef(false);

    const close = () => {
        setOpenId(null);
        setSwipingId(null);
    };

    const getContent = (wrapper: HTMLElement) =>
        wrapper.querySelector(":scope > .ui-swipe-content") as HTMLElement | null;

    /** 把行放到某个位置：offset 是负的就是往左露出按钮 */
    const place = (content: HTMLElement, offset: number, animate: boolean) => {
        if (squeeze) {
            content.style.transition = animate ? "width 0.2s ease" : "none";
            content.style.width = offset < 0 ? `calc(100% - ${-offset}px)` : "100%";
            return;
        }
        content.style.transition = animate ? "transform 0.2s ease" : "none";
        content.style.transform = `translateX(${offset}px)`;
    };

    const onPointerDown = (e: React.PointerEvent<HTMLDivElement>, id: string, opts?: { left?: boolean; right?: boolean; onSwipeRight?: () => void }) => {
        suppressClickRef.current = false;
        if (openId && openId !== id) close();
        const base = openId === id ? -width : 0;
        gestureRef.current = {
            id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, base,
            locked: false, offset: base, direction: null,
            left: opts?.left !== false,
            right: opts?.right === true,
            onSwipeRight: opts?.onSwipeRight ?? null,
        };
    };

    const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const g = gestureRef.current;
        if (!g || g.pointerId !== e.pointerId) return;
        const dx = e.clientX - g.startX;
        const dy = e.clientY - g.startY;
        if (!g.locked) {
            // 竖向意图（滚动/长按排序）时放弃手势；横向超过阈值才锁定
            if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
                gestureRef.current = null;
                return;
            }
            if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(dy)) return;
            // 方向约束：左滑需该行允许左滑，右滑需该行允许右滑
            if (dx < 0 && !g.left) return;
            if (dx > 0 && !g.right) return;
            g.locked = true;
            g.direction = dx < 0 ? "left" : "right";
            setSwipingId(g.id);
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        }
        if (e.cancelable) e.preventDefault();
        const content = getContent(e.currentTarget);
        if (!content) return;
        // 左滑露右侧操作；右滑向右位移（多选选中手势）
        g.offset = g.direction === "right"
            ? Math.min(width, Math.max(0, g.base + dx))
            : Math.min(0, Math.max(-width, g.base + dx));
        place(content, g.offset, false);
    };

    const onPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
        const g = gestureRef.current;
        if (!g || g.pointerId !== e.pointerId) return;
        gestureRef.current = null;
        if (!g.locked) return;
        suppressClickRef.current = true;
        const content = getContent(e.currentTarget);
        // 右滑超过阈值 → 触发右滑回调（多选选中），随后回弹
        if (g.direction === "right" && g.offset > width / 2) {
            const onRight = g.onSwipeRight;
            if (content) place(content, 0, true);
            const id = g.id;
            setOpenId(null);
            window.setTimeout(() => setSwipingId(cur => (cur === id ? null : cur)), 220);
            onRight?.();
            return;
        }
        const open = g.offset < -width / 2;
        if (content) place(content, open ? -width : 0, true);
        if (open) {
            setOpenId(g.id);
        } else {
            const id = g.id;
            setOpenId(null);
            // 等回弹动画结束再卸载按钮，避免闪烁
            window.setTimeout(() => setSwipingId(cur => (cur === id ? null : cur)), 220);
        }
    };

    // 横滑结束后浏览器可能补发一次 click，交由行内 onClick 消费掉
    const consumeClickSuppression = () => {
        if (!suppressClickRef.current) return false;
        suppressClickRef.current = false;
        return true;
    };

    return {
        width,
        squeeze,
        openId,
        swipingId,
        close,
        onPointerDown,
        onPointerMove,
        onPointerEnd,
        consumeClickSuppression,
        isRevealed: (id: string) => swipingId === id || openId === id,
        isOpen: (id: string) => openId === id,
    };
}

export type SwipeActionsController = ReturnType<typeof useSwipeActions>;

export function SwipeActionRow({ controller, id, disabled, actions, onTouchStart, onSwipeRight, rightSwipeEnabled = false, leftSwipeDisabled = false, className, children }: {
    controller: SwipeActionsController;
    id: string;
    className?: string;
    disabled?: boolean;
    actions: ReactNode;
    onTouchStart?: (e: React.TouchEvent<HTMLDivElement>) => void;
    onSwipeRight?: () => void;
    rightSwipeEnabled?: boolean;
    leftSwipeDisabled?: boolean;
    children: ReactNode;
}) {
    return (
        <div
            className={className ? `ui-swipe-wrap ${className}` : "ui-swipe-wrap"}
            data-swipe-id={id}
            data-swiping={controller.isRevealed(id) ? "true" : undefined}
            onTouchStart={onTouchStart}
            onPointerDown={disabled ? undefined : (e) => controller.onPointerDown(e, id, { left: !leftSwipeDisabled, right: rightSwipeEnabled, onSwipeRight })}
            onPointerMove={disabled ? undefined : controller.onPointerMove}
            onPointerUp={disabled ? undefined : controller.onPointerEnd}
            onPointerCancel={disabled ? undefined : controller.onPointerEnd}
        >
            {controller.isRevealed(id) && <div className="ui-swipe-actions">{actions}</div>}
            <div
                className="ui-swipe-content"
                style={controller.squeeze ? {
                    width: controller.isOpen(id) ? `calc(100% - ${controller.width}px)` : "100%",
                    transition: "width 0.2s ease",
                } : {
                    transform: `translateX(${controller.isOpen(id) ? -controller.width : 0}px)`,
                    transition: "transform 0.2s ease",
                }}
            >
                {children}
            </div>
        </div>
    );
}
