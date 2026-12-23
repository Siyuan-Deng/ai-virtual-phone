"use client";

// 「气泡和挂件」：选谁用哪个气泡、戴哪个挂件，以及做新的。
// 「这个聊天」没选的格子跟随「全部聊天」。

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ImagePlus, Pencil, Plus } from "lucide-react";
import {
    buildBubbleSkinCss,
    buildPendantCss,
    createDecorId,
    DECOR_NONE,
    deleteDecorItem,
    isSvgCode,
    PENDANT_MAX_BYTES,
    resolveDecor,
    saveAvatarPendant,
    saveBubbleSkin,
    setSessionDecor,
    setSharedDecor,
    sharedDecorKey,
    useChatDecor,
    type AvatarPendant,
    type BubbleSkin,
    type DecorSlot,
    type SharedDecorKey,
} from "@/lib/chat-decor";
import { ChatDecorStyles, PendantLayer } from "@/components/chat/chat-decor";
import { ChatFallbackAvatar } from "@/components/chat/chat-fallback-avatar";
import { ConfirmDialog } from "@/components/ui/modal";
import { PageShell } from "@/components/ui/page-shell";

export type DecorPerson = { key: string; name: string; avatar: string | null };

const bubbleExample = (side: "left" | "right") => `/* 气泡本身 */
.bubble {
  background: linear-gradient(135deg, #ffe3ec, #ffd0de);
  color: #7a3b50;
  border: 1.5px solid #ffb6cb;
  border-radius: 18px;
  border-bottom-${side}-radius: 4px;
}

/* 角上的小装饰 */
.bubble::after {
  content: "♡";
  position: absolute;
  top: -9px;
  ${side}: -5px;
  font-size: 14px;
  color: #ff7fa3;
}
`;

const PREVIEW_TEXTS = {
    left: ["在干嘛", "今天会下雨，出门记得带伞"],
    right: ["好呀", "知道啦，伞已经放进包里了"],
};

const ownerName = (owner: SharedDecorKey) => (owner === "self" ? "我" : " TA ");

const PENDANT_CSS_EXAMPLE = `/* 盖在头像上的那一层 */
.pendant {
  border-radius: 50%;
  border: 2px dashed #ff9dbb;
  animation: spin 12s linear infinite;
}

/* 头像本身 */
.avatar { box-shadow: 0 0 10px #ffc2d4; }

@keyframes spin {
  to { rotate: 360deg; }
}
`;

const PENDANT_SVG_EXAMPLE = `<svg viewBox="0 0 100 100">
  <g fill="#ff8fb1">
    <path d="M74 20c-6-9-19-3-15 7 2 6 9 9 15 14 6-5 13-8 15-14 4-10-9-16-15-7z">
      <animateTransform attributeName="transform" type="translate"
        values="0 0; 0 -4; 0 0" dur="1.6s" repeatCount="indefinite"/>
    </path>
  </g>
</svg>
`;

function AvatarPicture({ src }: { src: string | null }) {
    return src ? <img src={src} alt="" className="w-full h-full object-cover" draggable={false} /> : <ChatFallbackAvatar />;
}

function DecorAvatar({ src, pendant, imageUrl, size }: { src: string | null; pendant?: AvatarPendant; imageUrl?: string | null; size: number }) {
    return (
        <span className="chat-decor-avatar" style={{ width: size, height: size }} {...(pendant ? { "data-pendant-frame": pendant.id } : {})}>
            <span className="chat-avatar-clip"><AvatarPicture src={src} /></span>
            {pendant && <PendantLayer pendant={pendant} imageUrl={imageUrl} />}
        </span>
    );
}

function DecorBubble({ skinId, side, children }: { skinId?: string; side: "left" | "right"; children: string }) {
    return (
        <span
            className={`chat-decor-bubble chat-bubble-role-${side === "right" ? "user" : "assistant"}`}
            {...(skinId ? { "data-bubble-skin": skinId, "data-bubble-side": side } : {})}
        >
            <span>{children}</span>
        </span>
    );
}

type Editing =
    | { slot: "bubble"; item: BubbleSkin; isNew: boolean }
    | { slot: "pendant"; item: AvatarPendant; isNew: boolean };

export function ChatDecorPage({ sessionId, people, onBack }: {
    sessionId: string;
    people: DecorPerson[];
    onBack: () => void;
}) {
    const decor = useChatDecor();
    const [scope, setScope] = useState<"session" | "shared">("session");
    const [personKey, setPersonKey] = useState(people[0]?.key ?? "self");
    const [editing, setEditing] = useState<Editing | null>(null);

    // 全部聊天共用的只分 TA / 我
    const shownPeople = useMemo<DecorPerson[]>(() => {
        if (scope === "session") return people;
        const firstOf = (key: SharedDecorKey) => people.find(item => sharedDecorKey(item.key) === key);
        return [
            { key: "char", name: "TA", avatar: firstOf("char")?.avatar ?? null },
            { key: "self", name: "我", avatar: firstOf("self")?.avatar ?? null },
        ];
    }, [people, scope]);
    const person = shownPeople.find(item => item.key === personKey) ?? shownPeople[0];
    const sharedKey: SharedDecorKey = scope === "shared" ? (person.key as SharedDecorKey) : sharedDecorKey(person.key);
    const side = sharedKey === "self" ? "right" : "left";

    // TA 和我各有一份，改一边的不会动到另一边
    const bubbles = decor.bubbles.filter(item => item.owner === sharedKey);
    const pendants = decor.pendants.filter(item => item.owner === sharedKey);

    const sharedPick = decor.shared[sharedKey] ?? {};
    const ownPick = decor.sessions[sessionId]?.[person.key] ?? {};
    const pickedOf = (slot: DecorSlot): string | undefined => (scope === "session" ? ownPick[slot] : sharedPick[slot] ?? DECOR_NONE);
    const pick = (slot: DecorSlot, value: string | undefined) => {
        if (scope === "session") setSessionDecor(sessionId, person.key, slot, value);
        else setSharedDecor(person.key as SharedDecorKey, slot, value);
    };

    const switchScope = (next: "session" | "shared") => {
        setPersonKey(next === "shared" ? sharedKey : (people.find(item => sharedDecorKey(item.key) === sharedKey) ?? people[0])?.key);
        setScope(next);
    };

    if (editing?.slot === "bubble") {
        return (
            <BubbleEditor
                initial={editing.item}
                isNew={editing.isNew}
                onClose={() => setEditing(null)}
                onSaved={(skin) => {
                    if (editing.isNew) pick("bubble", skin.id);
                    setEditing(null);
                }}
            />
        );
    }
    if (editing?.slot === "pendant") {
        return (
            <PendantEditor
                initial={editing.item}
                isNew={editing.isNew}
                avatar={person.avatar}
                onClose={() => setEditing(null)}
                onSaved={(pendant) => {
                    if (editing.isNew) pick("pendant", pendant.id);
                    setEditing(null);
                }}
            />
        );
    }

    const sharedResolved = resolveDecor({ ...decor, sessions: {} }, "", sharedKey === "self" ? "self" : "char");
    const bubblePicked = pickedOf("bubble");
    const pendantPicked = pickedOf("pendant");
    const sampleText = side === "right" ? "好呀" : "在干嘛";

    return (
        <PageShell title="气泡和挂件" onBack={onBack}>
            <ChatDecorStyles decor={decor} />
            <div className="chat-decor-page">
                <div className="chat-decor-tabs" role="tablist">
                    <button type="button" role="tab" aria-selected={scope === "session"} onClick={() => switchScope("session")}>这个聊天</button>
                    <button type="button" role="tab" aria-selected={scope === "shared"} onClick={() => switchScope("shared")}>全部聊天</button>
                </div>

                <div className="chat-decor-people hide-scrollbar">
                    {shownPeople.map(item => (
                        <button
                            key={item.key}
                            type="button"
                            className="ui-chip shrink-0"
                            {...(item.key === person.key ? { "data-selected": "" } : {})}
                            onClick={() => setPersonKey(item.key)}
                        >
                            <span className="ui-chip-avatar"><AvatarPicture src={item.avatar} /></span>
                            {item.name}
                        </button>
                    ))}
                </div>

                <div className="chat-decor-heading">气泡</div>
                <div className="chat-decor-grid" data-slot="bubble">
                    {scope === "session" && (
                        <Tile label="跟随全部聊天" selected={!bubblePicked} onPick={() => pick("bubble", undefined)}>
                            <DecorBubble skinId={sharedResolved.bubble} side={side}>{sampleText}</DecorBubble>
                        </Tile>
                    )}
                    <Tile label="不换" selected={bubblePicked === DECOR_NONE} onPick={() => pick("bubble", DECOR_NONE)}>
                        <DecorBubble side={side}>{sampleText}</DecorBubble>
                    </Tile>
                    {bubbles.map(skin => (
                        <Tile
                            key={skin.id}
                            label={skin.name}
                            selected={bubblePicked === skin.id}
                            onPick={() => pick("bubble", skin.id)}
                            onEdit={() => setEditing({ slot: "bubble", item: skin, isNew: false })}
                        >
                            <DecorBubble skinId={skin.id} side={side}>{sampleText}</DecorBubble>
                        </Tile>
                    ))}
                    <Tile
                        label="做一个"
                        onPick={() => setEditing({ slot: "bubble", isNew: true, item: { id: createDecorId("bubble"), owner: sharedKey, name: `气泡 ${bubbles.length + 1}`, css: "" } })}
                    >
                        <Plus size={20} strokeWidth={1.6} />
                    </Tile>
                </div>

                <div className="chat-decor-heading">头像挂件</div>
                <div className="chat-decor-grid" data-slot="pendant">
                    {scope === "session" && (
                        <Tile label="跟随全部" selected={!pendantPicked} onPick={() => pick("pendant", undefined)}>
                            <DecorAvatar src={person.avatar} size={44} pendant={decor.pendants.find(item => item.id === sharedResolved.pendant)} />
                        </Tile>
                    )}
                    <Tile label="不戴" selected={pendantPicked === DECOR_NONE} onPick={() => pick("pendant", DECOR_NONE)}>
                        <DecorAvatar src={person.avatar} size={44} />
                    </Tile>
                    {pendants.map(pendant => (
                        <Tile
                            key={pendant.id}
                            label={pendant.name}
                            selected={pendantPicked === pendant.id}
                            onPick={() => pick("pendant", pendant.id)}
                            onEdit={() => setEditing({ slot: "pendant", item: pendant, isNew: false })}
                        >
                            <DecorAvatar src={person.avatar} size={44} pendant={pendant} />
                        </Tile>
                    ))}
                    <Tile
                        label="做一个"
                        onPick={() => setEditing({
                            slot: "pendant",
                            isNew: true,
                            item: { id: createDecorId("pendant"), owner: sharedKey, name: `挂件 ${pendants.length + 1}`, kind: "image", scale: 1.4, x: 0, y: 0 },
                        })}
                    >
                        <Plus size={20} strokeWidth={1.6} />
                    </Tile>
                </div>
            </div>
        </PageShell>
    );
}

function Tile({ label, selected, onPick, onEdit, children }: {
    label: string;
    selected?: boolean;
    onPick: () => void;
    onEdit?: () => void;
    children: React.ReactNode;
}) {
    return (
        <div className="chat-decor-tile" {...(selected ? { "data-selected": "" } : {})}>
            <button type="button" className="chat-decor-tile-main" aria-pressed={!!selected} onClick={onPick}>
                <span className="chat-decor-tile-stage">{children}</span>
                <span className="chat-decor-tile-name">{label}</span>
            </button>
            {onEdit && (
                <button type="button" className="chat-decor-tile-edit" aria-label={`编辑${label}`} onClick={onEdit}>
                    <Pencil size={13} strokeWidth={1.8} />
                </button>
            )}
        </div>
    );
}

function EditorFooter({ isNew, disabled, saving, onDelete, onSave }: {
    isNew: boolean;
    disabled: boolean;
    saving?: boolean;
    onDelete: () => void;
    onSave: () => void;
}) {
    return (
        <div className="flex gap-2">
            {!isNew && <button type="button" className="ui-btn ui-btn-soft-danger flex-1" onClick={onDelete} disabled={saving}>删除</button>}
            <button type="button" className="ui-btn ui-btn-soft-action flex-1" onClick={onSave} disabled={disabled || saving}>{saving ? "保存中…" : "保存"}</button>
        </div>
    );
}

function BubbleEditor({ initial, isNew, onClose, onSaved }: {
    initial: BubbleSkin;
    isNew: boolean;
    onClose: () => void;
    onSaved: (skin: BubbleSkin) => void;
}) {
    const [name, setName] = useState(initial.name);
    const [css, setCss] = useState(initial.css);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const previewId = `${initial.id}-draft`;
    const previewCss = useMemo(() => buildBubbleSkinCss({ ...initial, id: previewId, css }), [initial, previewId, css]);
    const side = initial.owner === "self" ? "right" : "left";

    return (
        <PageShell title={`${isNew ? "做" : "编辑"}${ownerName(initial.owner)}的气泡`} onBack={onClose}>
            <style dangerouslySetInnerHTML={{ __html: previewCss }} />
            <div className="chat-decor-page">
                <div className="chat-decor-preview" data-slot="bubble" data-side={side}>
                    {PREVIEW_TEXTS[side].map(text => <DecorBubble key={text} skinId={previewId} side={side}>{text}</DecorBubble>)}
                </div>
                <input className="ui-input" value={name} maxLength={20} aria-label="名字" placeholder="名字" onChange={event => setName(event.target.value)} />
                <textarea
                    className="ui-textarea font-mono ts-13 leading-relaxed"
                    style={{ minHeight: 260, resize: "vertical" }}
                    value={css}
                    aria-label="气泡的 CSS"
                    placeholder={".bubble {\n  background: #fff0f5;\n  border-radius: 18px;\n}"}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    onChange={event => setCss(event.target.value)}
                />
                <button type="button" className="ui-btn ui-btn-outline" onClick={() => setCss(bubbleExample(side))}>示例</button>
                <EditorFooter
                    isNew={isNew}
                    disabled={!css.trim()}
                    onDelete={() => setConfirmDelete(true)}
                    onSave={() => {
                        const skin = { ...initial, name: name.trim() || initial.name, css };
                        saveBubbleSkin(skin);
                        onSaved(skin);
                    }}
                />
            </div>
            {confirmDelete && (
                <ConfirmDialog
                    title={`删除「${initial.name}」？`}
                    message="用着它的聊天会变回原来的气泡。"
                    confirmLabel="删除"
                    variant="danger"
                    onCancel={() => setConfirmDelete(false)}
                    onConfirm={() => {
                        void deleteDecorItem("bubble", initial.id);
                        onClose();
                    }}
                />
            )}
        </PageShell>
    );
}

const STAGE_AVATAR = 96;

/** 从「文件」里选的 svg / apng，系统有时不给类型，按后缀补上，不然图显示不出来 */
function withImageType(file: File): Blob {
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (extension === "svg" && file.type !== "image/svg+xml") return new Blob([file], { type: "image/svg+xml" });
    if (extension === "apng" || file.type === "image/apng") return new Blob([file], { type: "image/png" });
    return file;
}

function PendantEditor({ initial, isNew, avatar, onClose, onSaved }: {
    initial: AvatarPendant;
    isNew: boolean;
    avatar: string | null;
    onClose: () => void;
    onSaved: (pendant: AvatarPendant) => void;
}) {
    const [draft, setDraft] = useState<AvatarPendant>(initial);
    const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null);
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const dragRef = useRef<{ id: number; x: number; y: number } | null>(null);
    const patch = (next: Partial<AvatarPendant>) => setDraft(current => ({ ...current, ...next }));

    useEffect(() => () => { if (image) URL.revokeObjectURL(image.url); }, [image]);

    const previewId = `${initial.id}-draft`;
    const code = draft.code ?? "";
    const isSvg = isSvgCode(code);
    const previewCss = useMemo(
        () => buildPendantCss({ ...draft, id: previewId }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [previewId, draft.kind, draft.code],
    );
    // 边打边看：没保存的代码不进 blob 缓存，直接用 data: 地址
    const svgUrl = useMemo(() => {
        if (draft.kind !== "code" || !isSvg) return null;
        const text = /<svg[^>]*\sxmlns=/i.test(code) ? code.trim() : code.trim().replace(/<svg/i, "<svg xmlns=\"http://www.w3.org/2000/svg\"");
        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
    }, [draft.kind, isSvg, code]);
    const imageUrl = draft.kind === "code" ? svgUrl : image?.url;

    const chooseFile = (file: File | undefined) => {
        if (!file) return;
        setError("");
        if (file.size > PENDANT_MAX_BYTES) {
            setError(`图片要小于 3MB，这张有 ${(file.size / 1024 / 1024).toFixed(1)}MB`);
            return;
        }
        const blob = withImageType(file);
        const url = URL.createObjectURL(blob);
        const probe = new Image();
        probe.onload = () => setImage({ blob, url });
        probe.onerror = () => {
            URL.revokeObjectURL(url);
            setError("这张图片打不开，换一张试试");
        };
        probe.src = url;
    };

    const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // 拿不到也能拖，只是手指移出框外就不跟了
        }
    };
    const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const from = dragRef.current;
        if (!from || from.id !== event.pointerId) return;
        const clamp = (value: number) => Math.round(Math.max(-150, Math.min(150, value)) * 10) / 10;
        const dx = ((event.clientX - from.x) / STAGE_AVATAR) * 100;
        const dy = ((event.clientY - from.y) / STAGE_AVATAR) * 100;
        dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        setDraft(current => ({ ...current, x: clamp(current.x + dx), y: clamp(current.y + dy) }));
    };
    const endDrag = () => { dragRef.current = null; };

    const ready = draft.kind === "code" ? !!code.trim() : !!(image || draft.assetId);

    const save = async () => {
        setSaving(true);
        setError("");
        const pendant = { ...draft, name: draft.name.trim() || initial.name };
        try {
            await saveAvatarPendant(pendant, pendant.kind === "image" ? image?.blob : undefined);
            onSaved(pendant);
        } catch {
            setError("保存失败，请重试");
            setSaving(false);
        }
    };

    return (
        <PageShell title={`${isNew ? "做" : "编辑"}${ownerName(initial.owner)}的挂件`} onBack={onClose}>
            {previewCss && <style dangerouslySetInnerHTML={{ __html: previewCss }} />}
            <div className="chat-decor-page">
                <div
                    className="chat-decor-preview"
                    data-slot="pendant"
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                >
                    <DecorAvatar src={avatar} size={STAGE_AVATAR} pendant={{ ...draft, id: previewId }} imageUrl={imageUrl} />
                </div>
                <div className="ui-slider-row">
                    <span className="ui-slider-label">大小</span>
                    <input
                        type="range"
                        className="ui-slider"
                        min={0.3}
                        max={3}
                        step={0.05}
                        value={draft.scale}
                        aria-label="大小"
                        onChange={event => patch({ scale: Number(event.target.value) })}
                    />
                    <button type="button" className="chat-decor-center" disabled={draft.x === 0 && draft.y === 0} onClick={() => patch({ x: 0, y: 0 })}>居中</button>
                </div>
                <input className="ui-input" value={draft.name} maxLength={20} aria-label="名字" placeholder="名字" onChange={event => patch({ name: event.target.value })} />
                <div className="chat-decor-tabs" role="tablist">
                    <button type="button" role="tab" aria-selected={draft.kind === "image"} onClick={() => patch({ kind: "image" })}>传图</button>
                    <button type="button" role="tab" aria-selected={draft.kind === "code"} onClick={() => patch({ kind: "code" })}>写代码</button>
                </div>
                {draft.kind === "image" ? (
                    <>
                        <input
                            ref={fileRef}
                            type="file"
                            accept="image/*,.svg,.apng,.gif,.webp"
                            className="hidden"
                            onChange={(event) => {
                                chooseFile(event.target.files?.[0]);
                                event.target.value = "";
                            }}
                        />
                        <button type="button" className="ui-btn ui-btn-outline" onClick={() => fileRef.current?.click()}>
                            <ImagePlus size={16} /> {image || draft.assetId ? "换一张" : "选图片"}
                        </button>
                    </>
                ) : (
                    <>
                        <textarea
                            className="ui-textarea font-mono ts-13 leading-relaxed"
                            style={{ minHeight: 220, resize: "vertical" }}
                            value={code}
                            aria-label="挂件的 CSS 或 SVG"
                            placeholder={".pendant {\n  border: 2px solid #ff9dbb;\n  border-radius: 50%;\n}\n\n或者直接贴 <svg>…</svg>"}
                            spellCheck={false}
                            autoCapitalize="off"
                            autoCorrect="off"
                            onChange={event => patch({ code: event.target.value })}
                        />
                        <div className="flex gap-2">
                            <button type="button" className="ui-btn ui-btn-outline flex-1" onClick={() => patch({ code: PENDANT_CSS_EXAMPLE })}>CSS 示例</button>
                            <button type="button" className="ui-btn ui-btn-outline flex-1" onClick={() => patch({ code: PENDANT_SVG_EXAMPLE })}>SVG 示例</button>
                        </div>
                    </>
                )}
                {error && <span className="menu-desc text-[var(--c-danger)]">{error}</span>}
                <EditorFooter isNew={isNew} disabled={!ready} saving={saving} onDelete={() => setConfirmDelete(true)} onSave={() => void save()} />
            </div>
            {confirmDelete && (
                <ConfirmDialog
                    title={`删除「${initial.name}」？`}
                    message="戴着它的头像会变回原来的样子。"
                    confirmLabel="删除"
                    variant="danger"
                    onCancel={() => setConfirmDelete(false)}
                    onConfirm={() => {
                        void deleteDecorItem("pendant", initial.id);
                        onClose();
                    }}
                />
            )}
        </PageShell>
    );
}
