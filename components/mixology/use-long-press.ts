"use client";

// 独家特调 · 长按：酒柜里长按一件进多选，长按文件夹出它的菜单。

import { useEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

/** 长按多久算长按（毫秒）、手指挪出多远就当是在滑、不算长按（像素） */
export const MIX_LONG_PRESS_MS = 460;
export const MIX_LONG_PRESS_SLOP = 10;

/** 长按松手也会变成一次点击，可能落在刚弹出来的东西上：吃掉它，手指重新按下就作废 */
function swallowNextClick(): void {
    const stop = () => {
        window.removeEventListener("click", swallow, true);
        window.removeEventListener("pointerdown", stop, true);
    };
    const swallow = (event: MouseEvent) => {
        event.stopPropagation();
        event.preventDefault();
        stop();
    };
    window.addEventListener("click", swallow, true);
    window.addEventListener("pointerdown", stop, true);
}

/** 展开到要能长按的元素上；电脑上右键也算。不传回调就什么都不挂 */
export function useMixLongPress(onLongPress?: () => void) {
    const press = useRef<{ x: number; y: number; timer: number } | null>(null);
    const cancel = () => {
        if (press.current) window.clearTimeout(press.current.timer);
        press.current = null;
    };
    useEffect(() => cancel, []);
    if (!onLongPress) return {};
    const fire = () => {
        cancel();
        swallowNextClick();
        onLongPress();
    };
    return {
        "data-pressable": "true",
        onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
            cancel();
            if (event.pointerType === "mouse" && event.button !== 0) return;
            press.current = { x: event.clientX, y: event.clientY, timer: window.setTimeout(fire, MIX_LONG_PRESS_MS) };
        },
        onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
            if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > MIX_LONG_PRESS_SLOP) cancel();
        },
        onPointerUp: cancel,
        onPointerCancel: cancel,
        onPointerLeave: cancel,
        onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
            event.preventDefault();
            // 安卓长按自带的右键事件会跟在后面来：手指这一下已经算过就不再算
            if ((event.nativeEvent as PointerEvent).pointerType === "touch" && !press.current) return;
            fire();
        },
    };
}
