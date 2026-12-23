"use client";

// 聊天窗里把选好的气泡和挂件画出来（数据和 CSS 改写在 lib/chat-decor）。

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
    buildBubbleSkinCss,
    buildPendantCss,
    loadPendantImage,
    peekPendantImage,
    resolveDecor,
    useChatDecor,
    type AvatarPendant,
    type ChatDecorState,
} from "@/lib/chat-decor";

/** 做好的气泡和挂件的样式。选择器只认自己的 id，没人用时不影响任何东西 */
export function ChatDecorStyles({ decor }: { decor: ChatDecorState }) {
    const css = useMemo(
        () => [...decor.bubbles.map(buildBubbleSkinCss), ...decor.pendants.map(buildPendantCss)].filter(Boolean).join("\n"),
        [decor.bubbles, decor.pendants],
    );
    return css ? <style dangerouslySetInnerHTML={{ __html: css }} /> : null;
}

function usePendantImage(pendant: AvatarPendant): string | null {
    const [url, setUrl] = useState<string | null>(() => peekPendantImage(pendant));
    useEffect(() => {
        let cancelled = false;
        void loadPendantImage(pendant).then((next) => {
            if (!cancelled) setUrl(next);
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pendant.kind, pendant.assetId, pendant.code]);
    return url;
}

/** 盖在头像上的那一层。imageUrl 只给编辑页用：图还没存，先看效果 */
export function PendantLayer({ pendant, imageUrl }: { pendant: AvatarPendant; imageUrl?: string | null }) {
    const stored = usePendantImage(pendant);
    const url = imageUrl === undefined ? stored : imageUrl;
    return (
        <span
            className="chat-avatar-pendant"
            data-pendant-id={pendant.id}
            aria-hidden="true"
            style={{ "--pendant-scale": pendant.scale, "--pendant-x": `${pendant.x}%`, "--pendant-y": `${pendant.y}%` } as CSSProperties}
        >
            {/* 用背景图，不用 <img>：美化和插件会按「头像里的 img」找头像，不能让它们拿到挂件 */}
            {url ? <span className="chat-avatar-pendant-image" style={{ backgroundImage: `url("${url}")` }} /> : null}
        </span>
    );
}

/**
 * 头像框里的内容。没戴挂件时原样返回，DOM 和以前一样；
 * 戴了才多包一层：框本身要放开裁切让挂件伸出去，头像改由里面这层按原来的圆角裁。
 */
export function PendantAvatar({ pendant, children }: { pendant?: AvatarPendant; children: ReactNode }) {
    if (!pendant) return <>{children}</>;
    return (
        <>
            <span className="chat-avatar-clip">{children}</span>
            <PendantLayer pendant={pendant} />
        </>
    );
}

export type PersonDecor = { bubble?: string; pendant?: AvatarPendant };

/** 这个聊天里某个人（"self" / self:身份id / 角色 id）现在用的气泡和挂件 */
export function useSessionDecor(sessionId: string): { decor: ChatDecorState; decorOf: (personKey: string) => PersonDecor } {
    const decor = useChatDecor();
    const decorOf = useMemo(() => {
        const cache = new Map<string, PersonDecor>();
        return (personKey: string): PersonDecor => {
            const cached = cache.get(personKey);
            if (cached) return cached;
            const pick = resolveDecor(decor, sessionId, personKey);
            const result = { bubble: pick.bubble, pendant: decor.pendants.find(item => item.id === pick.pendant) };
            cache.set(personKey, result);
            return result;
        };
    }, [decor, sessionId]);
    return { decor, decorOf };
}

/** 挂在头像框上的属性：放开裁切、给写 CSS 的挂件认 .avatar 用 */
export const pendantFrameProps = (pendant?: AvatarPendant) => (pendant ? { "data-pendant-frame": pendant.id } : {});
export const pendantHostProps = (pendant?: AvatarPendant) => (pendant ? { "data-has-pendant": "" } : {});
export const bubbleSkinProps = (bubble: string | undefined, side: "left" | "right") => (
    bubble ? { "data-bubble-skin": bubble, "data-bubble-side": side } : {}
);
