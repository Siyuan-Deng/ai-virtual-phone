"use client";

import { useState, useEffect, useCallback, useContext } from "react";
import { Plus, User, Trash2, FileEdit, AlertCircle, Camera, Link, X, Check, Copy, Folder, FolderPlus, FolderInput, Pencil, ChevronRight, Pin } from "lucide-react";
import { SettingsContext } from "../phone-settings-app";
import { loadUserIdentities, saveUserIdentities } from "@/lib/settings-storage";
import { buildPinnedEntries, buildRootEntries, groupItemsByFolder } from "@/lib/item-folders";
import { createUserIdentityFolder, loadUserIdentityFolders, saveUserIdentityFolders, type UserIdentityFolder } from "@/lib/user-identity-folders";
import { Input } from "@/components/ui/form";
import { BottomSheet, ConfirmDialog, ContentDialog } from "@/components/ui/modal";
import { AvatarCropDialog } from "@/components/chat/avatar-crop-dialog";

export type UserIdentity = {
    id: string;
    name: string;
    avatarUrl?: string;
    bio: string;
    gender: string;
    age: string;
    occupation: string;
    customSettings: string;
    /** 备注：只在选人设的地方帮你分清同名的面具，不发给模型 */
    note?: string;
    /** 在哪个文件夹里（设置页分组用，lib/user-identity-folders） */
    folderId?: string;
};

/** 复制一份放在原来那份后面（同一个文件夹）：内容全照抄，id 是新的，所以不带角色绑定 */
export function makeUserIdentityCopy(identities: UserIdentity[], identity: UserIdentity): { next: UserIdentity[]; copy: UserIdentity } {
    const copy: UserIdentity = {
        ...identity,
        id: `identity-${Date.now()}`,
        name: `${identity.name || "未命名身份"} 副本`,
    };
    const index = identities.findIndex(i => i.id === identity.id);
    const next = [...identities];
    next.splice(index < 0 ? next.length : index + 1, 0, copy);
    return { next, copy };
}

const DEFAULT_IDENTITIES: UserIdentity[] = [
    {
        id: "identity-1",
        name: "李斯特",
        bio: "一个普通的上班族，喜欢在周末去咖啡馆看书。",
        gender: "男",
        age: "26",
        occupation: "程序员",
        customSettings: "性格温和，说话带有一点理性逻辑。",
    },
    {
        id: "identity-2",
        name: "匿名用户",
        bio: "神秘的过客。",
        gender: "保密",
        age: "未知",
        occupation: "自由职业者",
        customSettings: "说话简短，带有神秘色彩。",
    }
];

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error("图片读取失败"));
        reader.readAsDataURL(blob);
    });
}

export function UserIdentitySettings() {
    const { setSubpageRightAction, setSubpageTitle, setOverrideBack } = useContext(SettingsContext);
    const [identities, setIdentitiesRaw] = useState<UserIdentity[]>([]);
    // 文件夹（和 API 配置一样）：currentFolderId 是正在看的文件夹，null = 最外层
    const [folders, setFolders] = useState<UserIdentityFolder[]>([]);
    const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
    const [folderNameDialog, setFolderNameDialog] = useState<{ mode: "create" } | { mode: "rename"; id: string } | null>(null);
    const [folderNameDraft, setFolderNameDraft] = useState("");
    const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState<string | null>(null);
    const [moveSelection, setMoveSelection] = useState<Set<string> | null>(null);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [isNewIdentity, setIsNewIdentity] = useState(false);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    // 选好的头像图先进圆形选取框（和聊天里换头像同一个），框里的部分才存成头像
    const [avatarCrop, setAvatarCrop] = useState<{ identityId: string; file: File } | null>(null);

    useEffect(() => {
        const saved = loadUserIdentities();
        if (saved.length > 0) {
            setIdentitiesRaw(saved);
        } else {
            setIdentitiesRaw(DEFAULT_IDENTITIES);
            saveUserIdentities(DEFAULT_IDENTITIES);
        }
        setFolders(loadUserIdentityFolders());
    }, []);

    const setIdentities = useCallback((next: UserIdentity[]) => {
        setIdentitiesRaw(next);
        saveUserIdentities(next);
    }, []);

    const addIdentity = useCallback(() => {
        const newIdentity: UserIdentity = {
            id: `identity-${Date.now()}`,
            name: "新身份",
            bio: "",
            gender: "保密",
            age: "",
            occupation: "",
            customSettings: "",
            // 在文件夹里新建就直接放进这个文件夹
            ...(currentFolderId ? { folderId: currentFolderId } : {}),
        };
        const next = [newIdentity, ...identities];
        setIdentities(next);
        setIsNewIdentity(true);
        setEditingId(newIdentity.id);
    }, [identities, setIdentities, currentFolderId]);

    const persistFolders = useCallback((next: UserIdentityFolder[]) => {
        setFolders(next);
        saveUserIdentityFolders(next);
    }, []);

    const currentFolder = currentFolderId ? folders.find(f => f.id === currentFolderId) ?? null : null;

    // 进了文件夹：标题栏显示文件夹名，返回先回到最外层
    useEffect(() => {
        if (currentFolder) {
            setOverrideBack(() => () => setCurrentFolderId(null));
            setSubpageTitle(currentFolder.name);
        } else {
            setOverrideBack(null);
            setSubpageTitle(null);
        }
    }, [currentFolder, setOverrideBack, setSubpageTitle]);

    // 离开这页时把标题和返回还回去
    useEffect(() => () => {
        setOverrideBack(null);
        setSubpageTitle(null);
    }, [setOverrideBack, setSubpageTitle]);

    useEffect(() => {
        // 「新建文件夹」和 API 页一样只放图标；文件夹只有一层，在文件夹里面不显示。
        // 两个按钮都直接放在标题栏右边那格里（不再包一层），美化按「新增身份」认这一页的写法不受影响
        setSubpageRightAction("identity",
            <>
            {currentFolderId ? null : (
                <button
                    type="button"
                    onClick={() => openFolderNameDialog({ mode: "create" })}
                    aria-label="新建文件夹"
                    title="新建文件夹"
                    className="mr-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-black/10 bg-white text-gray-800 transition-all hover:bg-gray-50 active:scale-95 focus:outline-none"
                >
                    <FolderPlus size={16} strokeWidth={1.8} />
                </button>
            )}
            <button
                onClick={addIdentity}
                className="inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-[20px] bg-black px-4 text-xs font-bold text-white shadow-sm transition-all hover:bg-gray-800 hover:shadow-md active:scale-95 focus:outline-none"
            >
                <Plus size={15} strokeWidth={1.8} />
                <span>新增身份</span>
            </button>
            </>
        );
        return () => setSubpageRightAction("identity", null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [addIdentity, setSubpageRightAction, currentFolderId, folders]);

    const updateIdentity = (id: string, updates: Partial<UserIdentity>) => {
        setIdentities(identities.map(i => i.id === id ? { ...i, ...updates } : i));
    };

    const removeIdentity = (id: string) => {
        const next = identities.filter(i => i.id !== id);
        setIdentities(next);
        if (editingId === id) {
            setEditingId(null);
            setIsNewIdentity(false);
        }
    };

    /** 复制一份放在原来那份后面，打开副本（方便改名） */
    const duplicateIdentity = (identity: UserIdentity) => {
        const { next, copy } = makeUserIdentityCopy(identities, identity);
        setIdentities(next);
        // 从新建的编辑页里复制：副本不算「新建」，点 × 不会把它删掉
        setIsNewIdentity(false);
        setEditingId(copy.id);
    };

    // --- 文件夹 ---
    function openFolderNameDialog(dialog: { mode: "create" } | { mode: "rename"; id: string }) {
        setFolderNameDraft(dialog.mode === "rename" ? folders.find(f => f.id === dialog.id)?.name ?? "" : "");
        setFolderNameDialog(dialog);
    }

    const submitFolderName = () => {
        const dialog = folderNameDialog;
        if (!dialog) return;
        setFolderNameDialog(null);
        if (dialog.mode === "create") {
            const folder = createUserIdentityFolder(folderNameDraft);
            persistFolders([folder, ...folders]);
            setCurrentFolderId(folder.id);
            return;
        }
        const name = folderNameDraft.trim().slice(0, 40);
        if (!name) return;
        persistFolders(folders.map(f => f.id === dialog.id ? { ...f, name } : f));
    };

    const toggleFolderPinned = (folderId: string) => {
        persistFolders(folders.map(f => f.id === folderId ? { ...f, pinned: f.pinned ? undefined : true } : f));
    };

    const removeFolder = (folderId: string) => {
        persistFolders(folders.filter(f => f.id !== folderId));
        // 里面的身份回到未分类，不跟着删
        if (identities.some(i => i.folderId === folderId)) {
            setIdentities(identities.map(i => i.folderId === folderId ? { ...i, folderId: undefined } : i));
        }
        if (currentFolderId === folderId) setCurrentFolderId(null);
    };

    const moveIdentitiesToFolder = (identityIds: Set<string>, folderId: string) => {
        if (identityIds.size === 0) return;
        setIdentities(identities.map(i => identityIds.has(i.id) ? { ...i, folderId } : i));
    };

    const renderIdentityCard = (identity: UserIdentity) => (
        <div
            key={identity.id}
            className="ui-config-card min-w-0 cursor-pointer overflow-hidden"
            style={{ aspectRatio: "3 / 2", padding: "12px", justifyContent: "space-between" }}
            role="button"
            tabIndex={0}
            aria-label={`编辑 ${identity.name || "身份"}`}
            onClick={() => setEditingId(identity.id)}
            onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setEditingId(identity.id);
                }
            }}
        >
            <div className="min-w-0 flex flex-col gap-1">
                <span className="truncate text-[calc(14.4px*var(--app-text-scale,1))] font-bold leading-tight text-[var(--c-text-title)]">{identity.name || "未命名身份"}</span>
                {/* 第二行：职业（备注）。备注和职业一样大、一样的颜色；两段都能各自省略，备注不会被长简介挤没 */}
                {(() => {
                    const base = identity.occupation || identity.bio || identity.gender || "";
                    const note = identity.note?.trim();
                    if (!base && !note) return <span className="menu-desc truncate">未填写身份信息</span>;
                    return (
                        <span className="menu-desc flex min-w-0">
                            {base ? <span className="truncate" style={{ flex: "0 1 auto" }}>{base}</span> : null}
                            {note ? <span className="truncate" style={{ flex: "0 1 auto" }}>{base ? `（${note}）` : note}</span> : null}
                        </span>
                    );
                })()}
            </div>
            <div className="flex items-end justify-between gap-2">
                {identity.avatarUrl ? (
                    <img src={identity.avatarUrl} alt={identity.name} className="h-9 w-9 rounded-full object-cover shrink-0" />
                ) : (
                    <div className="h-9 w-9 rounded-full bg-[var(--c-page-body-bg)] text-[var(--c-icon)] grid place-items-center shrink-0">
                        <User size={18} />
                    </div>
                )}

                <div className="flex gap-2 shrink-0 items-center">
                    <button
                        type="button"
                        onClick={(event) => {
                            event.stopPropagation();
                            setEditingId(identity.id);
                        }}
                        className="ui-link-btn"
                    >
                        <FileEdit size={18} />
                    </button>
                    <button
                        type="button"
                        onClick={(event) => {
                            event.stopPropagation();
                            setConfirmDeleteId(identity.id);
                        }}
                        className="ui-link-btn"
                        data-variant="danger"
                    >
                        <Trash2 size={18} />
                    </button>
                </div>
            </div>
        </div>
    );

    const grouped = groupItemsByFolder(identities, folders);
    // 没有拖动排序：最外层是置顶的文件夹，再其余文件夹，再没进文件夹的身份（照原来的顺序）
    const pinnedEntries = buildPinnedEntries(identities, folders, []);
    const rootEntries = buildRootEntries(identities, folders, []);

    // 文件夹卡也带 overflow-hidden：美化按身份卡（.ui-config-card.overflow-hidden）认这一页
    const renderFolderCard = (folder: UserIdentityFolder) => {
        const inside = grouped.inFolder(folder.id);
        return (
            <div
                key={folder.id}
                className="ui-config-card min-w-0 cursor-pointer overflow-hidden"
                style={{ aspectRatio: "3 / 2", padding: "12px", justifyContent: "space-between" }}
                role="button"
                tabIndex={0}
                aria-label={`打开文件夹 ${folder.name}`}
                onClick={() => setCurrentFolderId(folder.id)}
                onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setCurrentFolderId(folder.id);
                    }
                }}
            >
                <div className="min-w-0 flex flex-col gap-1.5">
                    <div className="min-w-0 flex items-center gap-[6px]">
                        <Folder size={16} className="shrink-0" />
                        <span className="truncate text-[calc(14.4px*var(--app-text-scale,1))] font-bold leading-tight text-[var(--c-text-title)]">{folder.name}</span>
                        {folder.pinned ? <Pin size={13} className="ml-auto shrink-0 opacity-45" aria-label="已置顶" /> : null}
                    </div>
                    <span className="menu-desc truncate">
                        {inside.length > 0 ? inside.map(i => i.name || "未命名身份").join("、") : "空文件夹"}
                    </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                    <span className="menu-desc ts-12">身份 {inside.length}</span>
                    <ChevronRight size={16} className="opacity-40" />
                </div>
            </div>
        );
    };

    return (
        <div className="flex flex-col gap-6">
            {currentFolder ? (
                <>
                    {/* 文件夹名已经在顶上标题栏里了；最前面的图钉是置顶这个文件夹，变黑就是已置顶（和 API 页一样） */}
                    <div className="flex justify-center gap-2 max-[420px]:gap-1.5">
                        <button
                            type="button"
                            onClick={() => toggleFolderPinned(currentFolder.id)}
                            aria-label={currentFolder.pinned ? "取消置顶文件夹" : "置顶文件夹"}
                            aria-pressed={currentFolder.pinned === true}
                            title={currentFolder.pinned ? "取消置顶" : "置顶"}
                            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-black/10 transition-all active:scale-95 ${currentFolder.pinned ? "bg-black text-white hover:bg-gray-800" : "bg-white text-gray-800 hover:bg-gray-50"}`}
                        >
                            <Pin size={15} strokeWidth={1.8} />
                        </button>
                        <button
                            type="button"
                            onClick={() => setMoveSelection(new Set())}
                            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[20px] bg-black whitespace-nowrap px-4 text-xs max-[420px]:px-3 font-bold text-white transition-all hover:bg-gray-800 active:scale-95"
                        >
                            <FolderInput size={15} strokeWidth={1.8} />
                            <span>移入身份</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => openFolderNameDialog({ mode: "rename", id: currentFolder.id })}
                            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[20px] border border-black/10 bg-white whitespace-nowrap px-4 text-xs max-[420px]:px-3 font-bold text-gray-800 transition-all hover:bg-gray-50 active:scale-95"
                        >
                            <Pencil size={15} strokeWidth={1.8} />
                            <span>重命名</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setConfirmDeleteFolderId(currentFolder.id)}
                            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[20px] border border-black/10 bg-white whitespace-nowrap px-4 text-xs max-[420px]:px-3 font-bold text-[var(--c-danger)] transition-all hover:bg-gray-50 active:scale-95"
                        >
                            <Trash2 size={15} strokeWidth={1.8} />
                            <span>删除文件夹</span>
                        </button>
                    </div>
                    {(() => {
                        const inside = grouped.inFolder(currentFolder.id);
                        return inside.length === 0 ? (
                            <div className="ui-empty mt-2">
                                <div className="ui-icon-circle">
                                    <Folder size={24} />
                                </div>
                                <span className="menu-label font-semibold">文件夹是空的</span>
                                <span className="menu-desc text-center max-w-[240px] !mt-0">
                                    点「移入身份」把已有的身份放进来，或者在这里直接新建。
                                </span>
                            </div>
                        ) : (
                            <div className="grid grid-cols-2 gap-3">
                                {inside.map(renderIdentityCard)}
                            </div>
                        );
                    })()}
                </>
            ) : (
                <>
            <div className="flex items-center">
                <h2 className="m-0 mx-2 ts-28 font-bold italic leading-none text-black">User Identity</h2>
            </div>

            {identities.length === 0 && folders.length === 0 ? (
                <div className="ui-empty">
                    <div className="ui-icon-circle">
                        <User size={24} />
                    </div>
                    <span className="menu-label font-semibold">没有身份卡片</span>
                    <span className="menu-desc max-w-[240px]">
                        在此管理您的个人身份信息，以便 AI 能够更好地了解您。
                    </span>
                    <button onClick={addIdentity} className="ui-btn ui-btn-primary rounded-[20px] mt-2">
                        <Plus size={16} /> 添加身份
                    </button>
                </div>
            ) : (
                <div className="grid grid-cols-2 gap-3">
                    {[...pinnedEntries, ...rootEntries].map(entry => (
                        entry.folder ? renderFolderCard(entry.folder) : entry.item ? renderIdentityCard(entry.item) : null
                    ))}
                </div>
            )}
                </>
            )}

            {editingId && (
                <div className="modal-overlay modal-overlay-bottom">
                    <div className="modal-sheet" data-ui="modal-sheet">
                        <div className="modal-header" data-ui="modal-header">
                            <button onClick={() => { if (isNewIdentity && editingId) removeIdentity(editingId); setIsNewIdentity(false); setEditingId(null); }} className="modal-header-btn modal-header-btn-muted"><X size={18} /></button>
                            <span className="modal-header-title">{isNewIdentity ? "添加身份" : "编辑身份"}</span>
                            <button onClick={() => { setIsNewIdentity(false); setEditingId(null); }} className="modal-header-btn modal-header-btn-action"><Check size={18} /></button>
                        </div>

                        <div className="modal-body hide-scrollbar flex flex-col gap-4 pb-10" data-ui="modal-body">
                            {(() => {
                                const identity = identities.find(c => c.id === editingId);
                                if (!identity) return null;
                                return (
                                    <>
                                        {/* Avatar upload + URL */}
                                        <div className="flex flex-col items-center gap-2">
                                            <div
                                                onClick={() => {
                                                    const input = document.createElement("input");
                                                    input.type = "file";
                                                    input.accept = "image/*";
                                                    input.onchange = () => {
                                                        const file = input.files?.[0];
                                                        if (file) setAvatarCrop({ identityId: identity.id, file });
                                                    };
                                                    input.click();
                                                }}
                                                className="ui-avatar-upload"
                                            >
                                                {identity.avatarUrl ? (
                                                    <>
                                                        <img src={identity.avatarUrl} alt="" className="w-full h-full object-cover" />
                                                        <div className="absolute bottom-0 left-0 right-0 flex justify-center ui-avatar-upload-overlay">
                                                            <Camera size={14} color="#fff" />
                                                        </div>
                                                    </>
                                                ) : (
                                                    <>
                                                        <User size={28} className="text-[var(--c-icon-active)]" />
                                                        <span className="ts-10 mt-[2px] text-[var(--c-icon-active)]">点击上传</span>
                                                    </>
                                                )}
                                            </div>
                                            <div className="flex items-center gap-[6px] w-full max-w-[280px]">
                                                <Link size={14} className="shrink-0 text-[var(--c-text)]" />
                                                <Input
                                                    type="text"
                                                    value={identity.avatarUrl?.startsWith("data:") ? "" : (identity.avatarUrl || "")}
                                                    onChange={(e) => updateIdentity(identity.id, { avatarUrl: e.target.value })}
                                                    placeholder="或粘贴图片URL..."
                                                    className="flex-1 ts-12 px-[10px] py-[6px]"
                                                />
                                            </div>
                                        </div>

                                        <div className="flex gap-3">
                                            <div className="flex flex-col gap-1 flex-1 min-w-0">
                                                <label className="menu-desc ml-1">名字 (Name)</label>
                                                <Input
                                                    type="text"
                                                    value={identity.name}
                                                    onChange={(e) => updateIdentity(identity.id, { name: e.target.value })}
                                                    placeholder="您希望AI怎么称呼您..."
                                                    className="font-medium"
                                                />
                                            </div>
                                            <div className="flex flex-col gap-1 w-[90px] shrink-0">
                                                <label className="menu-desc ml-1">性别</label>
                                                <select
                                                    value={identity.gender}
                                                    onChange={(e) => updateIdentity(identity.id, { gender: e.target.value })}
                                                    className="ui-select"
                                                >
                                                    <option value="保密">保密</option>
                                                    <option value="男">男</option>
                                                    <option value="女">女</option>
                                                    <option value="其他">其他</option>
                                                </select>
                                            </div>
                                        </div>

                                        {folders.length > 0 && (
                                            <div className="flex flex-col gap-1">
                                                <label className="menu-desc ml-1">所在文件夹</label>
                                                <select
                                                    value={identity.folderId && folders.some(f => f.id === identity.folderId) ? identity.folderId : ""}
                                                    onChange={(e) => updateIdentity(identity.id, { folderId: e.target.value || undefined })}
                                                    className="ui-select"
                                                >
                                                    <option value="">未分类</option>
                                                    {folders.map(folder => (
                                                        <option key={folder.id} value={folder.id}>{folder.name}</option>
                                                    ))}
                                                </select>
                                            </div>
                                        )}

                                        <div className="flex flex-col gap-1">
                                            <label className="menu-desc ml-1">备注 (不进入上下文)</label>
                                            <input
                                                type="text"
                                                value={identity.note ?? ""}
                                                onChange={(e) => updateIdentity(identity.id, { note: e.target.value })}
                                                placeholder="同名的面具靠它分，比如：现代都市、古风线"
                                                className="ui-input"
                                            />
                                        </div>

                                        <div className="flex gap-3">
                                            <div className="flex flex-col gap-1 flex-1 min-w-0">
                                                <label className="menu-desc ml-1">年龄 (Age)</label>
                                                <input
                                                    type="text"
                                                    value={identity.age}
                                                    onChange={(e) => updateIdentity(identity.id, { age: e.target.value })}
                                                    placeholder="例如: 24, 未知"
                                                    className="ui-input"
                                                />
                                            </div>
                                            <div className="flex flex-col gap-1 flex-1 min-w-0">
                                                <label className="menu-desc ml-1">职业 (Occupation)</label>
                                                <input
                                                    type="text"
                                                    value={identity.occupation}
                                                    onChange={(e) => updateIdentity(identity.id, { occupation: e.target.value })}
                                                    placeholder="例如: 学生, 自由职业"
                                                    className="ui-input"
                                                />
                                            </div>
                                        </div>

                                        <div className="flex flex-col gap-1">
                                            <label className="menu-desc ml-1">简介 (Bio)</label>
                                            <textarea
                                                value={identity.bio}
                                                onChange={(e) => updateIdentity(identity.id, { bio: e.target.value })}
                                                placeholder="简单描述一下自己，这会作为AI了解您的基础背景..."
                                                rows={3}
                                                className="ui-textarea"
                                            />
                                        </div>

                                        <div className="flex flex-col gap-1">
                                            <label className="menu-desc ml-1">自定义设定 (Custom Settings)</label>
                                            <textarea
                                                value={identity.customSettings}
                                                onChange={(e) => updateIdentity(identity.id, { customSettings: e.target.value })}
                                                placeholder="更深度的性格爱好描述，对话的特殊要求等..."
                                                rows={4}
                                                className="ui-textarea"
                                            />
                                        </div>
                                        <button type="button" onClick={() => duplicateIdentity(identity)} className="ui-btn ui-btn-soft-action mt-2 w-full">
                                            <Copy size={16} /> 复制这个身份
                                        </button>
                                    </>
                                )
                            })()}
                        </div>
                    </div>
                </div>
            )}

            {avatarCrop && (() => {
                const target = identities.find(i => i.id === avatarCrop.identityId);
                return (
                    <AvatarCropDialog
                        title={`${target?.name || "我"}的头像`}
                        currentUrl={target?.avatarUrl || null}
                        canReset={false}
                        initialFile={avatarCrop.file}
                        onSave={async (blob) => {
                            const dataUrl = await blobToDataUrl(blob);
                            updateIdentity(avatarCrop.identityId, { avatarUrl: dataUrl });
                            setAvatarCrop(null);
                        }}
                        onClose={() => setAvatarCrop(null)}
                    />
                );
            })()}

            {folderNameDialog && (
                <ContentDialog
                    title={folderNameDialog.mode === "create" ? "新建文件夹" : "重命名文件夹"}
                    confirmLabel={folderNameDialog.mode === "create" ? "新建" : "保存"}
                    cancelLabel="取消"
                    onConfirm={submitFolderName}
                    onCancel={() => setFolderNameDialog(null)}
                >
                    <input
                        type="text"
                        value={folderNameDraft}
                        maxLength={40}
                        autoFocus
                        placeholder="文件夹名称"
                        onChange={(e) => setFolderNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                submitFolderName();
                            }
                        }}
                        className="ui-input w-full"
                    />
                </ContentDialog>
            )}

            {confirmDeleteFolderId && (
                <ConfirmDialog
                    title="删除文件夹？"
                    message="只删文件夹，里面的身份不会删除，会回到未分类。"
                    icon={AlertCircle}
                    variant="danger"
                    confirmLabel="删除文件夹"
                    cancelLabel="取消"
                    onConfirm={() => {
                        removeFolder(confirmDeleteFolderId);
                        setConfirmDeleteFolderId(null);
                    }}
                    onCancel={() => setConfirmDeleteFolderId(null)}
                />
            )}

            {moveSelection && currentFolder && (() => {
                const candidates = identities.filter(i => i.folderId !== currentFolder.id);
                const folderName = (identity: UserIdentity) => folders.find(f => f.id === identity.folderId)?.name ?? "未分类";
                return (
                    <BottomSheet title={`移入「${currentFolder.name}」`} onClose={() => setMoveSelection(null)}>
                        <div className="flex flex-col gap-2">
                            {candidates.length === 0 ? (
                                <div className="menu-desc text-center py-6">没有别的身份可以移进来了</div>
                            ) : (
                                <div className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
                                    {candidates.map(identity => {
                                        const checked = moveSelection.has(identity.id);
                                        const note = identity.note?.trim();
                                        return (
                                            <button
                                                key={identity.id}
                                                type="button"
                                                className="binding-sheet-option"
                                                data-selected={checked}
                                                aria-pressed={checked}
                                                onClick={() => setMoveSelection(prev => {
                                                    const next = new Set(prev ?? []);
                                                    if (next.has(identity.id)) next.delete(identity.id); else next.add(identity.id);
                                                    return next;
                                                })}
                                            >
                                                <span className="binding-sheet-check">{checked && <Check size={15} />}</span>
                                                <span className="binding-sheet-option-text">
                                                    {identity.name || "未命名身份"}
                                                    {note ? <span className="binding-sheet-option-hint">（{note}）</span> : null}
                                                </span>
                                                <span className="binding-sheet-option-meta">{folderName(identity)}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                            <button
                                type="button"
                                className="ui-btn ui-btn-primary w-full"
                                disabled={moveSelection.size === 0}
                                onClick={() => {
                                    moveIdentitiesToFolder(moveSelection, currentFolder.id);
                                    setMoveSelection(null);
                                }}
                            >
                                <FolderInput size={16} /> 移入{moveSelection.size > 0 ? `（${moveSelection.size}）` : ""}
                            </button>
                        </div>
                    </BottomSheet>
                );
            })()}

            {confirmDeleteId && (
                <ConfirmDialog
                    title="确认删除？"
                    message="删除身份卡片后无法恢复。是否继续？"
                    icon={AlertCircle}
                    variant="danger"
                    confirmLabel="确认删除"
                    cancelLabel="取消"
                    onConfirm={() => {
                        removeIdentity(confirmDeleteId);
                        setConfirmDeleteId(null);
                    }}
                    onCancel={() => setConfirmDeleteId(null)}
                />
            )}
        </div>
    );
}
