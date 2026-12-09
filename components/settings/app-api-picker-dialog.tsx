"use client";

// 在用的地方（比如聊天设置）直接改「这个角色在这个应用里单独用哪个 API」。
// 弹窗和设置 → 绑定里选 API 的是同一个样子，改的也是同一份绑定。
// 不走绑定、自己存的地方（独家特调的某一局）传 custom：选中哪个、继承那行写什么、选了怎么存都由它定。
// 一行左滑出「复制 / 编辑」：编辑打开的就是设置 → API 设置里那张编辑页。

import { useMemo, useState } from "react";
import { Check, X } from "lucide-react";
import { loadApiConfigs } from "@/lib/settings-storage";
import { loadApiConfigFolders, loadApiConfigRootOrder } from "@/lib/api-config-folders";
import { inheritedCharacterAppApiLabel, loadCharacterAppApiId, saveCharacterAppApiId } from "@/lib/app-api-binding";
import { BindingSheetFolderOptions } from "./folder-picker-options";
import { useApiRowSwipe, type ApiPickerSkin } from "./api-config-editor";

export function AppApiPickerDialog({
    characterId = "",
    appId = "",
    title,
    onClose,
    custom,
    skin,
}: {
    characterId?: string;
    appId?: string;
    title: string;
    onClose: () => void;
    custom?: {
        selected?: string;
        inheritLabel: string;
        onPick: (apiConfigId: string | undefined) => void;
    };
    /** 有自己配色的 App（独家特调）：弹窗和左滑打开的编辑页都换成它那一套颜色 */
    skin?: ApiPickerSkin;
}) {
    const [openFolderId, setOpenFolderId] = useState<string | null>(null);
    const rowSwipe = useApiRowSwipe({ skin });
    // 复制、编辑完（rowSwipe.revision 变了）重新读名字和顺序
    const data = useMemo(() => ({
        items: loadApiConfigs().map(c => ({ id: c.id, name: c.name || c.provider, folderId: c.folderId, pinned: c.pinned })),
        folders: loadApiConfigFolders(),
        rootOrder: loadApiConfigRootOrder(),
        selected: custom ? custom.selected : loadCharacterAppApiId(characterId, appId),
        inheritLabel: custom ? custom.inheritLabel : inheritedCharacterAppApiLabel(characterId, appId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [characterId, appId, custom?.selected, custom?.inheritLabel, rowSwipe.revision]);

    const pick = (apiConfigId: string | undefined) => {
        if (!rowSwipe.allowPick()) return;
        if (custom) custom.onPick(apiConfigId);
        else saveCharacterAppApiId(characterId, appId, apiConfigId);
        onClose();
    };

    return (
        <>
        <div className={skin ? `modal-overlay ${skin.className}` : "modal-overlay"} data-ui="modal" onClick={onClose}>
            <div
                className="binding-picker-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={title}
                onClick={(event) => event.stopPropagation()}
            >
                <div className="binding-picker-header">
                    <button type="button" className="binding-picker-icon-btn" onClick={onClose} aria-label="关闭">
                        <X size={17} />
                    </button>
                    <h3 className="binding-picker-title">{title}</h3>
                    <span className="binding-picker-header-spacer" />
                </div>
                <div className="binding-picker-body">
                    <div className="binding-sheet-list">
                        <BindingSheetFolderOptions
                            items={data.items}
                            folders={data.folders}
                            rootOrder={data.rootOrder}
                            openFolderId={openFolderId}
                            onOpenFolder={setOpenFolderId}
                            isSelected={id => data.selected === id}
                            onPick={pick}
                            wrapItem={rowSwipe.wrap}
                            unsetRow={(
                                <button
                                    type="button"
                                    className="binding-sheet-option"
                                    data-selected={!data.selected}
                                    onClick={() => pick(undefined)}
                                >
                                    <span className="binding-sheet-check">{!data.selected && <Check size={15} />}</span>
                                    <span className="binding-sheet-option-text">{data.inheritLabel}</span>
                                </button>
                            )}
                            emptyRow={<div className="binding-sheet-empty">暂无可选 API 配置，请先在 API 设置页面创建。</div>}
                        />
                    </div>
                </div>
            </div>
        </div>
        {rowSwipe.editor}
        </>
    );
}
