"use client";

// 独家特调 · 文件夹的几处界面：列表里的文件夹行、文件夹菜单、放进文件夹、起名、
// 导入时选放哪、表单里那一栏「文件夹」。数据和规则见 lib/mixology/folders。

import { useState } from "react";
import { ChevronDown, ChevronRight, Download, Folder, FolderMinus, FolderPlus, Pencil, Pin, PinOff, Trash2, X } from "lucide-react";
import {
    mixFolderChoiceName,
    type MixFolder,
    type MixFolderChoice,
} from "@/lib/mixology/folders";
import { MIX_KIND_LABELS, MIX_SLOT_ORDER, type MixMaterial } from "@/lib/mixology/types";
import { useMixLongPress } from "./use-long-press";

/** 列表里的文件夹：和材料横条一个样子，下面一行是里面有什么 */
export function MixFolderRow({ folder, names, badge, onOpen, onLongPress }: {
    folder: MixFolder;
    /** 里面每件的名字（件数按它算） */
    names: string[];
    badge?: string;
    onOpen: () => void;
    onLongPress?: () => void;
}) {
    const pressProps = useMixLongPress(onLongPress);
    // 里面的多半叫「某某 · 台湾腔」，文件夹已经叫「某某」了，这里不再重复
    const prefix = `${folder.name} · `;
    const inside = names.map((name) => (name.startsWith(prefix) ? name.slice(prefix.length) : name)).join("、");
    return (
        <div className="mix-mat-row mix-folder-row" role="button" aria-label={`打开文件夹 ${folder.name}`} onClick={onOpen} {...pressProps}>
            <div className="mix-mat-row-glyph"><Folder size={22} /></div>
            <div className="mix-mat-info">
                <div className="mix-mat-name">
                    <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{folder.name}</span>
                    {folder.pinned ? <Pin size={12} className="mix-folder-pin" aria-label="已置顶" /> : null}
                    {badge ? <span className="mix-mat-badge">{badge}</span> : null}
                </div>
                <div className="mix-mat-hook">{inside || "空文件夹"}</div>
            </div>
            <span className="mix-folder-count">{names.length}<ChevronRight size={16} aria-hidden="true" /></span>
        </div>
    );
}

/** 文件夹里装的叫什么 */
export function mixFolderNoun(folder: MixFolder): string {
    return folder.scope === "recipe" ? "配方" : folder.scope === "game" ? "对局" : "材料";
}

export function MixFolderMenu({ folder, onRename, onTogglePinned, onExport, onDelete, onClose }: {
    folder: MixFolder;
    onRename: () => void;
    onTogglePinned: () => void;
    /** 里面有能导出的材料时才传 */
    onExport?: () => void;
    onDelete: () => void;
    onClose: () => void;
}) {
    return (
        <div className="mix-sheet-mask" onClick={onClose}>
            <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="mix-sheet-head">
                    <div className="mix-sheet-title">{folder.name}</div>
                    <button type="button" className="mix-icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
                </div>
                <div className="mix-sheet-body">
                    <button type="button" className="mix-action-row" onClick={onRename}><Pencil size={17} /><span>重命名</span></button>
                    <button type="button" className="mix-action-row" onClick={onTogglePinned}>
                        {folder.pinned ? <PinOff size={17} /> : <Pin size={17} />}<span>{folder.pinned ? "取消置顶" : "置顶"}</span>
                    </button>
                    {onExport ? (
                        <button type="button" className="mix-action-row" onClick={onExport}><Download size={17} /><span>导出整个文件夹</span></button>
                    ) : null}
                    <button type="button" className="mix-action-row" data-tone="danger" onClick={onDelete}><Trash2 size={17} /><span>删除文件夹，包含的{mixFolderNoun(folder)}将保留</span></button>
                </div>
            </div>
        </div>
    );
}

/** 起名的小弹层：新建和重命名文件夹共用 */
export function MixFolderNameSheet({ title, initial = "", confirmText, onSubmit, onClose }: {
    title: string;
    initial?: string;
    confirmText: string;
    onSubmit: (name: string) => void;
    onClose: () => void;
}) {
    const [draft, setDraft] = useState(initial);
    return (
        <div className="mix-sheet-mask" onClick={onClose}>
            <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="mix-sheet-head">
                    <div className="mix-sheet-title">{title}</div>
                    <button type="button" className="mix-icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
                </div>
                <div className="mix-sheet-body">
                    <input className="mix-input" value={draft} autoFocus maxLength={40} onChange={(e) => setDraft(e.target.value)} placeholder="文件夹名" aria-label="文件夹名" />
                    <div className="mix-form-footer">
                        <button type="button" className="mix-ghost-btn" onClick={onClose}>取消</button>
                        <button type="button" className="mix-brew-btn" disabled={!draft.trim()} onClick={() => onSubmit(draft.trim())}>{confirmText}</button>
                    </div>
                </div>
            </div>
        </div>
    );
}

/** 放进文件夹：点一个就放进去；都在同一个文件夹里时不再列它 */
export function MixFolderMoveSheet({ title, folders, from, onMove, onClose }: {
    title: string;
    /** 能放的文件夹：名字和里面现在有几件 */
    folders: { name: string; count: number }[];
    /** 选的这些现在分别在哪个文件夹（没分的是 null） */
    from: (string | null)[];
    onMove: (name: string | null) => void;
    onClose: () => void;
}) {
    const [naming, setNaming] = useState(false);
    if (naming) {
        return (
            <MixFolderNameSheet
                title="新建文件夹"
                confirmText="放进去"
                onSubmit={onMove}
                onClose={() => setNaming(false)}
            />
        );
    }
    const targets = folders.filter((folder) => !from.every((name) => name === folder.name));
    return (
        <div className="mix-sheet-mask" onClick={onClose}>
            <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="mix-sheet-head">
                    <div className="mix-sheet-title">{title}</div>
                    <button type="button" className="mix-icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
                </div>
                <div className="mix-sheet-body">
                    <div className="mix-mat-list">
                        {targets.map((folder) => (
                            <div className="mix-mat-row mix-folder-row" role="button" key={folder.name} onClick={() => onMove(folder.name)}>
                                <div className="mix-mat-row-glyph"><Folder size={22} /></div>
                                <div className="mix-mat-info">
                                    <div className="mix-mat-name"><span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{folder.name}</span></div>
                                    <div className="mix-mat-hook">{folder.count ? `共 ${folder.count} 件` : "空文件夹"}</div>
                                </div>
                            </div>
                        ))}
                        <div className="mix-mat-row mix-folder-row" role="button" onClick={() => setNaming(true)}>
                            <div className="mix-mat-row-glyph"><FolderPlus size={22} /></div>
                            <div className="mix-mat-info"><div className="mix-mat-name"><span>新建文件夹</span></div></div>
                        </div>
                        {from.some(Boolean) ? (
                            <div className="mix-mat-row mix-folder-row" role="button" onClick={() => onMove(null)}>
                                <div className="mix-mat-row-glyph"><FolderMinus size={22} /></div>
                                <div className="mix-mat-info"><div className="mix-mat-name"><span>移出文件夹</span></div></div>
                            </div>
                        ) : null}
                    </div>
                </div>
            </div>
        </div>
    );
}

/** 表单里选文件夹那一栏：下拉选，选「新建文件夹」时下面多一格写名字 */
export function MixFolderField({ value, names, newName = "", onChange }: {
    value: MixFolderChoice;
    /** 现成的文件夹 */
    names: string[];
    /** 选「新建文件夹」时先填好的名字 */
    newName?: string;
    onChange: (choice: MixFolderChoice) => void;
}) {
    const creating = "newName" in value;
    return (
        <>
            <span className="mix-folder-select">
                <select
                    className="mix-input"
                    aria-label="文件夹"
                    // 文件夹名是自己起的，前面加一个字符，和「不放」「新建」分得开
                    value={creating ? "new" : value.name === null ? "none" : `:${value.name}`}
                    onChange={(e) => {
                        const next = e.target.value;
                        onChange(next === "new" ? { newName } : { name: next === "none" ? null : next.slice(1) });
                    }}
                >
                    <option value="none">不放文件夹</option>
                    <option value="new">新建文件夹</option>
                    {names.map((name) => <option value={`:${name}`} key={name}>{name}</option>)}
                </select>
                <ChevronDown size={16} aria-hidden="true" />
            </span>
            {creating ? (
                <input className="mix-input mix-folder-new" value={value.newName} maxLength={40} onChange={(e) => onChange({ newName: e.target.value })} placeholder="文件夹名" aria-label="新文件夹名" />
            ) : null}
        </>
    );
}

/** 一次导入好几件（或一整杯配方）时先问放哪 */
export function MixImportSheet({ title, materials, name, names, onImport, onClose }: {
    title: string;
    materials: MixMaterial[];
    /** 选「新建文件夹」时先填好的名字 */
    name: string;
    /** 这几格里现成的文件夹 */
    names: string[];
    onImport: (folder: string | null) => void;
    onClose: () => void;
}) {
    const [choice, setChoice] = useState<MixFolderChoice>({ name: null });
    return (
        <div className="mix-sheet-mask" onClick={onClose}>
            <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="mix-sheet-head">
                    <div className="mix-sheet-title">{title}</div>
                    <button type="button" className="mix-icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
                </div>
                <div className="mix-sheet-body">
                    <label className="mix-form-label" style={{ marginTop: 4 }}>放进文件夹</label>
                    <MixFolderField value={choice} names={names} newName={name} onChange={setChoice} />
                    <label className="mix-form-label">里面有</label>
                    <div className="mix-export-list">
                        {MIX_SLOT_ORDER.filter((kind) => materials.some((m) => m.kind === kind)).map((kind) => (
                            <div className="mix-export-kind" key={kind}>
                                <b>{MIX_KIND_LABELS[kind]}</b>
                                <span>{materials.filter((m) => m.kind === kind).map((m) => m.name).join("、")}</span>
                            </div>
                        ))}
                    </div>
                    <div className="mix-form-footer">
                        <button type="button" className="mix-ghost-btn" onClick={onClose}>取消</button>
                        <button type="button" className="mix-brew-btn" onClick={() => onImport(mixFolderChoiceName(choice))}>导入</button>
                    </div>
                </div>
            </div>
        </div>
    );
}

