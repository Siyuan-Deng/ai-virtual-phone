"use client";

// 把会话里存的「这个聊天单独用的头像」（图片库 id）换成能直接显示的地址。读过的记住，切回来不闪。

import { useEffect, useState } from "react";
import { getChatImageFromIndexedDB, saveChatImageToIndexedDB } from "@/lib/chat-asset-storage";
import { CHAT_MESSAGE_AVATAR_PREFIX, findChatMessageById, replaceAvatarOverrideRef } from "@/lib/chat-storage";

const resolved = new Map<string, string>();
const pendingPhotoAvatars = new Map<string, Promise<string | null>>();
/** chatmsg:照片id → 存好的图片库 id：同一张照片再被换上时不再裁一遍、存一份 */
const photoAvatarIds = new Map<string, string>();

/** 照片裁成正中的方形头像（最大 512）；透明的 PNG / WebP 留成 PNG */
async function squareAvatar(src: string): Promise<{ blob: Blob; url: string } | null> {
    const img = new Image();
    if (/^https?:/i.test(src)) img.crossOrigin = "anonymous";
    await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("头像照片读不出来"));
        img.src = src;
    });
    const w = img.naturalWidth, h = img.naturalHeight;
    const side = Math.min(w, h);
    if (!side) return null;
    const size = Math.min(512, side);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const type = /^data:image\/(png|webp|gif)/i.test(src) ? "image/png" : "image/jpeg";
    if (type === "image/jpeg") {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, size, size);
    }
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.9));
    return blob ? { blob, url: canvas.toDataURL(type, 0.9) } : null;
}

/** 角色自己换的头像（chatmsg:照片消息id）：裁好显示，同时存进图片库、把记的 id 换成图片库的（照片消息删了也还在） */
function resolvePhotoAvatar(ref: string): Promise<string | null> {
    const running = pendingPhotoAvatars.get(ref);
    if (running) return running;
    const job = (async () => {
        try {
            const photo = findChatMessageById(ref.slice(CHAT_MESSAGE_AVATAR_PREFIX.length));
            const raw = photo?.mediaUrl;
            if (!raw) return null;
            const src = /^(data:|https?:|blob:)/i.test(raw) ? raw : await getChatImageFromIndexedDB(raw);
            if (!src) return null;
            const square = await squareAvatar(src);
            if (!square) return null;
            resolved.set(ref, square.url);
            const id = await saveChatImageToIndexedDB(square.blob);
            resolved.set(id, square.url);
            photoAvatarIds.set(ref, id);
            replaceAvatarOverrideRef(ref, id);
            return square.url;
        } catch (error) {
            console.warn("[ChatAvatar] 换头像的照片处理失败：", error);
            return null;
        } finally {
            pendingPhotoAvatars.delete(ref);
        }
    })();
    pendingPhotoAvatars.set(ref, job);
    return job;
}

async function resolveRef(ref: string): Promise<string | null> {
    if (ref.startsWith("data:") || ref.startsWith("http://") || ref.startsWith("https://") || ref.startsWith("blob:")) return ref;
    const cached = resolved.get(ref);
    if (cached) {
        // 同一张照片之前已经存好：把记的 chatmsg:… 换成存好的 id
        const savedId = photoAvatarIds.get(ref);
        if (savedId) replaceAvatarOverrideRef(ref, savedId);
        return cached;
    }
    if (ref.startsWith(CHAT_MESSAGE_AVATAR_PREFIX)) return resolvePhotoAvatar(ref);
    const url = await getChatImageFromIndexedDB(ref);
    if (url) resolved.set(ref, url);
    return url;
}

function syncResolve(overrides: Record<string, string> | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, ref] of Object.entries(overrides || {})) {
        if (/^(data:|https?:|blob:)/.test(ref)) out[key] = ref;
        else if (resolved.has(ref)) out[key] = resolved.get(ref)!;
    }
    return out;
}

/** key（"self" / 角色 id）→ 头像地址；没换过的 key 不在里面 */
export function useChatAvatarOverrides(overrides: Record<string, string> | undefined): Record<string, string> {
    const signature = JSON.stringify(overrides || {});
    const [urls, setUrls] = useState<Record<string, string>>(() => syncResolve(overrides));
    useEffect(() => {
        let cancelled = false;
        const entries = Object.entries(overrides || {});
        setUrls(syncResolve(overrides));
        void Promise.all(entries.map(async ([key, ref]) => [key, await resolveRef(ref)] as const)).then((pairs) => {
            if (cancelled) return;
            const next: Record<string, string> = {};
            for (const [key, url] of pairs) if (url) next[key] = url;
            setUrls(next);
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signature]);
    return urls;
}
