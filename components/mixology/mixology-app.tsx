"use client";

// 独家特调 · App 主壳：酒材/配方（官网在线共享页）/ 吧台（单槽轮盘调配）/
// 酒柜（十类材料 TAG + 瀑布与列表）/ 对局（酒局记录）。
// 视觉：近黑 + 紫罗兰 + 琥珀金的暗色酒吧质感，见 styles/mixology.css。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
    Archive, ChevronLeft, Copy, Download, FolderInput, GlassWater, ImageDown, ImagePlus, Martini, MessageSquareDashed, MoreHorizontal, Palette, Pencil, Play, Plug, Plus, RefreshCw, Settings, Share2, SlidersHorizontal, Sparkles, Trash2, Upload, Users, Wine, X } from "lucide-react";
import {
    clearMixMaterialPublished,
    clearMixRecipePublished,
    deleteMixMaterial,
    deleteMixRecipe,
    deleteMixSession,
    patchMixSessionMeta,
    getMixBuiltin,
    getMixMaterial,
    isMixBuiltinId,
    listMixPickables,
    MIX_CABINET_UPDATED_EVENT,
    getMixRecipe,
    loadMixCabinet,
    loadMixProfile,
    loadMixRecipes,
    loadMixSessions,
    migrateMixFolders,
    markMixMaterialSynced,
    markMixRecipeSynced,
    saveMixMaterial,
    saveMixProfile,
    saveMixRecipe,
    withKeptMixCover,
    type MixProfile,
} from "@/lib/mixology/storage";
import { deleteMixFolder, ensureMixFolder, fileMixItems, groupByMixFolder, loadMixFolderPlaces, loadMixFolders, mixFolderChoiceName, mixFolderNameFromFile, moveToMixFolder, patchMixFolder, type MixFolder, type MixFolderChoice, type MixFolderItem, type MixFolderScope } from "@/lib/mixology/folders";
import { mixRoundCount, runMixSessionStart, startMixSession } from "@/lib/mixology/engine";
import { disposeMixSandboxesForMaterial } from "@/lib/mixology/mechanism-runtime";
import { mixKindRunsActiveCode } from "@/lib/mixology/types";
import {
    createMixId,
    MIX_KIND_LABELS,
    MIX_KIND_SECTION_LABELS,
    MIX_OPENING_GENERATE,
    MIX_OPENING_NONE,
    MIX_SLOT_ORDER,
    mixCloudState,
    mixKindHasCover,
    type MixCharacterCard,
    type MixMaterial,
    type MixMaterialKind,
    type MixRecipe,
    type MixSession,
    mixEntryFor,
    mixSlotEntries,
    mixSlotFirstId,
    type MixSlotEntry,
} from "@/lib/mixology/types";
import { fetchCurrentAccount } from "@/lib/account-client";
import { MixHallGoneError, shareHallMaterial, shareHallRecipe, updateHallMaterial, updateHallRecipe } from "@/lib/mixology/hall-client";
import { canExportMixMaterial, exportMixMaterial, exportMixMaterialPng, exportMixRecipeFile, importMixRecipePack, mixTrustedMechanismNames, parseMixMaterialsFromJson, parseMixMaterialsFromPng, parseMixRecipeFile } from "@/lib/mixology/transfer";
import { MixGuideToggle, MixMaterialEditor, readCoverFile } from "./mixology-editor";
import { MixAppCssSheet } from "./app-css-sheet";
import { MixExportSheet } from "./export-sheet";
import { MixFolderField, MixFolderMenu, MixFolderMoveSheet, MixFolderNameSheet, mixFolderNoun, MixFolderRow, MixImportSheet } from "./folders";
import { MixSettingsSheet } from "./settings-sheet";
import { SessionCustomCSS } from "@/components/ui/session-custom-css";
import { nightSlotKeys } from "@/lib/night-mode";
import { loadMixAppCss, MIX_APP_CSS_EVENT, loadMixHallEnabled, MIX_HALL_ENABLED_EVENT } from "@/lib/mixology/app-css";
import { MixMatAutoCover, mixMatHasAutoCover } from "./mixology-preview";
import { MixologyGame } from "./mixology-game";
import { CommentThread, MixologyHall } from "./mixology-hall";
import { AuthorAvatar, KindGlyph, MatCard, MixKindAvatar, MaterialDetail, MixConfirm, MixTagList, SealedNote, formatMixTime } from "./mixology-shared";
import { MixConnectorSheet } from "./connector-sheet";
import { MixSlotEditor } from "./slot-editor";
import { describeMixCondition } from "@/lib/mixology/state";

/** 头像统一压成 192px JPEG dataURL 的小圆图，随发布上云也不占地方 */
async function readAvatarFile(file: File): Promise<string> {
    const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
    });
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("图片解码失败"));
        el.src = dataUrl;
    });
    const size = 192;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const scale = Math.max(size / img.width, size / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    canvas.getContext("2d")?.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
    return canvas.toDataURL("image/jpeg", 0.85);
}

type MixTab = "menu" | "hall" | "bar" | "cabinet" | "games";

/**
 * 酒局列表上的名字：「角色名 · 配方名」。配方名本身已经以角色名开头的
 *（导入的「车哉煦 · 白页杂志」这种）就不再叠一次角色名。
 */
function mixSessionLabel(session: MixSession): string {
    const charName = session.charName.trim();
    const recipeName = session.recipe.name.trim();
    if (!recipeName) return charName;
    if (!charName || recipeName.startsWith(charName)) return recipeName;
    return `${charName} · ${recipeName}`;
}

// ── 主组件 ──

export function MixologyApp({ onClose }: { onClose: () => void }) {
    const [tab, setTab] = useState<MixTab>("bar");
    const [cabinet, setCabinet] = useState<MixMaterial[]>(() => loadMixCabinet());
    const [recipes, setRecipes] = useState<MixRecipe[]>(() => loadMixRecipes());
    const [sessions, setSessions] = useState<MixSession[]>(() => loadMixSessions());
    const [cabinetKind, setCabinetKind] = useState<MixMaterialKind>("character");
    // 文件夹：酒柜每一格（角色卡除外）、我的配方、对局各有各的一套；正看着哪个也各记各的（没有就是最外层）
    const [folders, setFolders] = useState<MixFolder[]>(() => { migrateMixFolders(); return loadMixFolders(); });
    const [places, setPlaces] = useState(() => loadMixFolderPlaces());
    const [openFolders, setOpenFolders] = useState<Partial<Record<MixFolderScope, string>>>({});
    const [pickerFolderId, setPickerFolderId] = useState<string | null>(null);
    const [folderMenu, setFolderMenu] = useState<MixFolder | null>(null);
    const [folderRenaming, setFolderRenaming] = useState<MixFolder | null>(null);
    /** 在哪一处新建空文件夹（多选时一件都没选就点了「文件夹」） */
    const [folderCreating, setFolderCreating] = useState<MixFolderScope | null>(null);
    const [moving, setMoving] = useState<{ title: string; items: MixFolderItem[] } | null>(null);
    /** scopes：导入的东西会落在哪几处 */
    const [importing, setImporting] = useState<{ title: string; name: string; materials: MixMaterial[]; scopes: MixFolderScope[]; run: (folder: string | null) => void } | null>(null);
    const bodyRef = useRef<HTMLDivElement | null>(null);
    const rootScroll = useRef<Partial<Record<MixFolderScope, number>>>({});
    // 酒材/配方页手动刷新：令牌触发子组件重拉，loading 驱动头部图标旋转
    const [hallReload, setHallReload] = useState(0);
    const [hallLoading, setHallLoading] = useState(false);
    // 大厅（全部）/ 我的发布：头部刷新按钮左侧的滑动切换，两个在线页共用
    const [hallScope, setHallScope] = useState<"all" | "mine">("all");
    // 酒材页当前 TAG：状态在壳层，TAG 行渲染在滚动容器之外（真固定，不随橡皮筋回弹）
    const [hallKind, setHallKind] = useState<MixMaterialKind>("character");
    // 自己的账号 id：酒柜详情里的评论区用它判断"哪条评论可删"
    const [myId, setMyId] = useState("");
    // 创作者资料：发布到酒材/配方页时的署名与头像（酒柜头部可编辑）
    const [profile, setProfile] = useState<MixProfile>(() => loadMixProfile());
    const [profileOpen, setProfileOpen] = useState(false);
    // 连接器管理：玩家自己的外部接口配置（机括 mix.call 用），酒柜页头部打开
    const [connectorsOpen, setConnectorsOpen] = useState(false);
    const [profileName, setProfileName] = useState("");
    const [profileAvatar, setProfileAvatar] = useState("");
    const avatarFileRef = useRef<HTMLInputElement | null>(null);
    const [detail, setDetail] = useState<MixMaterial | null>(null);
    // 导入的角色卡内容改不了，封面可以自己配一张（列表、对局背景都用它）
    const detailCoverRef = useRef<HTMLInputElement | null>(null);
    /** 导入的角色卡的「上传替换」 */
    const detailCardRef = useRef<HTMLInputElement | null>(null);
    // 整个 App 的界面 CSS（日间一份，夜间搭配另配）；编辑面板在吧台/对局等页的右上角
    const [appCss, setAppCss] = useState(() => loadMixAppCss());
    const [cssOpen, setCssOpen] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    // 酒材 / 配方页开关（设置里，默认关）：关着时这两页和分享、创作者资料、评论的入口都收起
    const [hallOn, setHallOn] = useState(() => loadMixHallEnabled());
    useEffect(() => {
        const onChange = (e: Event) => setHallOn(Boolean((e as CustomEvent).detail));
        window.addEventListener(MIX_HALL_ENABLED_EVENT, onChange);
        return () => window.removeEventListener(MIX_HALL_ENABLED_EVENT, onChange);
    }, []);
    useEffect(() => {
        if (!hallOn && (tab === "menu" || tab === "hall")) setTab("bar");
    }, [hallOn, tab]);
    useEffect(() => {
        const onChange = (e: Event) => setAppCss(String((e as CustomEvent).detail ?? ""));
        window.addEventListener(MIX_APP_CSS_EVENT, onChange);
        return () => window.removeEventListener(MIX_APP_CSS_EVENT, onChange);
    }, []);
    const [editor, setEditor] = useState<{ kind: MixMaterialKind; initial?: MixMaterial } | null>(null);
    // 编辑弹窗标题旁 ⓘ 的开合：每次打开编辑器都从收起开始（ⓘ 默认不显示，只有美化打开它才有用）
    const [editorGuideOpen, setEditorGuideOpen] = useState(false);
    useEffect(() => { setEditorGuideOpen(false); }, [editor]);
    const [barTab, setBarTab] = useState<"create" | "mine">("create");
    const [recipeMenu, setRecipeMenu] = useState<MixRecipe | null>(null);
    /** 重命名：⋯ 菜单里点「重命名」打开的小弹层（draft 是正在输入的新名字） */
    const [renaming, setRenaming] = useState<{ recipe: MixRecipe; draft: string } | null>(null);
    const [confirm, setConfirm] = useState<{
        title: string;
        body?: ReactNode;
        confirmText: string;
        tone?: "danger";
        run: () => void;
    } | null>(null);
    const [barSlots, setBarSlots] = useState<Partial<Record<MixMaterialKind, MixSlotEntry[]>>>({});
    /**
     * 吧台的"改搭配存回原杯"模式：从我的配方装载时记下原杯（自己的、导入的都算），
     * 按调配时直接覆写它（保留 imported 标记与署名）再开局。导入的配方内容动不了，但用哪件材料随便换。
     */
    const [barEditing, setBarEditing] = useState<MixRecipe | null>(null);
    const [slotPicker, setSlotPicker] = useState<MixMaterialKind | null>(null);
    const [slotEditor, setSlotEditor] = useState<MixMaterialKind | null>(null);
    const [nameSheetOpen, setNameSheetOpen] = useState(false);
    /** 对局列表上改某一局的备注 */
    const [noteEdit, setNoteEdit] = useState<{ id: string; label: string; draft: string; folder: MixFolderChoice } | null>(null);
    const [recipeName, setRecipeName] = useState("");
    const [openingPicker, setOpeningPicker] = useState<MixRecipe | null>(null);
    const [playing, setPlaying] = useState<string | null>(null);
    const [toast, setToast] = useState("");
    const [wheelIndex, setWheelIndex] = useState(0);
    const wheelRef = useRef<HTMLDivElement | null>(null);
    const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const showToast = useCallback((message: string) => {
        setToast(message);
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(""), 2200);
    }, []);

    /** 常驻型 toast：上传这类要等一会儿的动作挂着不消失，结束时用定时 toast 顶掉 */
    const showStickyToast = useCallback((message: string) => {
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = null;
        setToast(message);
    }, []);

    useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

    useEffect(() => {
        // 账号 id 只给酒柜详情的评论区用：那两页关着就不必去问
        if (!hallOn) return;
        let cancelled = false;
        void fetchCurrentAccount()
            .then((res) => { if (!cancelled && res.account) setMyId(res.account.id); })
            .catch(() => { /* 未登录/自部署：匿名浏览态 */ });
        return () => { cancelled = true; };
    }, [hallOn]);

    const refresh = useCallback(() => {
        setCabinet(loadMixCabinet());
        setRecipes(loadMixRecipes());
        setSessions(loadMixSessions());
        setFolders(loadMixFolders());
        setPlaces(loadMixFolderPlaces());
    }, []);

    // 小卷工具直写酒柜/配方后广播这个事件——不监听的话，App 开着时
    // 助手替用户建好的材料要等下一次自发操作才会出现在列表里
    useEffect(() => {
        const onExternalUpdate = () => refresh();
        window.addEventListener(MIX_CABINET_UPDATED_EVENT, onExternalUpdate);
        return () => window.removeEventListener(MIX_CABINET_UPDATED_EVENT, onExternalUpdate);
    }, [refresh]);

    /**
     * 从酒材页/大厅点「编辑」进来：那边已经把自己的作品取回本地了，
     * 这里负责切到酒柜、切到它所在的 TAG，并直接打开编辑页（仍带着云端关联）。
     */
    const openLocalEditor = useCallback((materialId: string) => {
        const material = getMixMaterial(materialId);
        if (!material) { showToast("没找到这件材料。"); return; }
        refresh();
        setTab("cabinet");
        setOpenFolders((prev) => ({ ...prev, [material.kind]: undefined }));
        setCabinetKind(material.kind);
        setEditor({ kind: material.kind, initial: material });
    }, [refresh, showToast]);

    const cabinetFiltered = useMemo(
        () => cabinet.filter((m) => m.kind === cabinetKind),
        [cabinet, cabinetKind],
    );

    // ── 文件夹 ──
    /** 正看着的列表归哪一处；不分文件夹的（角色卡、创建配方、大厅）是 null */
    const folderScope: MixFolderScope | null = tab === "cabinet"
        ? (cabinetKind === "character" ? null : cabinetKind)
        : tab === "games" ? "game" : tab === "bar" && barTab === "mine" ? "recipe" : null;
    const openFolder = (folderScope && folders.find((f) => f.scope === folderScope && f.id === openFolders[folderScope])) || null;
    const openFolderId = openFolder?.id ?? null;
    const enterFolder = (folder: MixFolder) => {
        rootScroll.current[folder.scope] = bodyRef.current?.scrollTop ?? 0;
        setOpenFolders((prev) => ({ ...prev, [folder.scope]: folder.id }));
    };
    const leaveFolder = () => {
        if (folderScope) setOpenFolders((prev) => ({ ...prev, [folderScope]: undefined }));
    };
    /** 点上面那排格子：换到那一格的最外层；点的就是这一格，等于从文件夹里出来 */
    const switchCabinetKind = (kind: MixMaterialKind) => {
        leaveFolder();
        if (kind === cabinetKind) return;
        rootScroll.current[kind] = 0;
        setOpenFolders((prev) => ({ ...prev, [kind]: undefined }));
        setCabinetKind(kind);
    };
    // 点进文件夹从头看，出来回到刚才的位置
    useLayoutEffect(() => {
        if (bodyRef.current && folderScope) bodyRef.current.scrollTop = openFolderId ? 0 : rootScroll.current[folderScope] ?? 0;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在进出文件夹时动，换页签照旧
    }, [openFolderId]);
    const foldersOf = (scope: MixFolderScope) => folders.filter((f) => f.scope === scope);
    /** 这件东西现在在哪个文件夹（名字） */
    const folderNameOf = (id: string) => folders.find((f) => f.id === places[id])?.name ?? null;
    /** 这几处现成的文件夹，同名的算一个 */
    const folderNamesOf = (scopes: MixFolderScope[]) => [...new Set(folders.filter((f) => scopes.includes(f.scope)).map((f) => f.name))];
    const cabinetView = groupByMixFolder(cabinetFiltered, foldersOf(cabinetKind), places, openFolderId);
    const recipesView = groupByMixFolder(recipes, foldersOf("recipe"), places, openFolderId);
    const sessionsView = groupByMixFolder(sessions, foldersOf("game"), places, openFolderId);
    const pickerAll = slotPicker
        ? groupByMixFolder(listMixPickables(slotPicker), foldersOf(slotPicker), places, pickerFolderId)
        : { groups: [], items: [] };
    // 挑材料时空文件夹没什么可点的，不列
    const pickerView = { ...pickerAll, groups: pickerAll.groups.filter((group) => group.items.length) };
    const pickerFolder = slotPicker && pickerFolderId ? folders.find((f) => f.id === pickerFolderId) ?? null : null;
    useEffect(() => { setPickerFolderId(null); }, [slotPicker]);

    const handleMove = (name: string | null) => {
        if (!moving) return;
        fileMixItems(moving.items, name);
        setMoving(null);
        stopSelecting();
        refresh();
        showToast(name ? `已放进「${name}」。` : "已移出文件夹。");
    };

    // 酒柜多选（长按一件进来）：换格子、进出文件夹都不丢已选的，几格的材料能一起归类、导出成一个文件
    const [selecting, setSelecting] = useState(false);
    const [pickedIds, setPickedIds] = useState<string[]>([]);
    const [exporting, setExporting] = useState<{ materials: MixMaterial[]; name?: string } | null>(null);
    /** 别人的作品能挑来归类，不能导出；角色卡不分文件夹，别人的角色卡就两样都不行 */
    const canPick = (m: MixMaterial) => (m.kind === "character" ? canExportMixMaterial(m) : !isMixBuiltinId(m.id));
    const pickedMaterials = useMemo(
        () => MIX_SLOT_ORDER.flatMap((kind) => cabinet.filter((m) => m.kind === kind && pickedIds.includes(m.id))),
        [cabinet, pickedIds],
    );
    const pickedMovable = pickedMaterials.filter((m) => m.kind !== "character");
    const pageItems = cabinetView.items.filter(canPick);
    const pageAllPicked = pageItems.length > 0 && pageItems.every((m) => pickedIds.includes(m.id));
    const stopSelecting = () => { setSelecting(false); setPickedIds([]); };
    const togglePicked = (material: MixMaterial) => {
        if (!canPick(material)) {
            showToast("从集市或配方里导入的别人的作品不能导出。");
            return;
        }
        setPickedIds((ids) => (ids.includes(material.id) ? ids.filter((id) => id !== material.id) : [...ids, material.id]));
    };
    const startSelecting = (material: MixMaterial) => {
        setSelecting(true);
        togglePicked(material);
    };
    const togglePage = () => {
        const page = pageItems.map((m) => m.id);
        setPickedIds((ids) => (pageAllPicked ? ids.filter((id) => !page.includes(id)) : [...new Set([...ids, ...page])]));
    };
    /** 打开导出弹层：里面夹着别人的作品就只导自己的，并说一声 */
    const openExport = (materials: MixMaterial[], name?: string) => {
        const own = materials.filter(canExportMixMaterial);
        if (!own.length) {
            showToast("从集市或配方里导入的别人的作品不能导出。");
            return;
        }
        setExporting({ materials: own, name });
        if (own.length < materials.length) showToast(`有 ${materials.length - own.length} 件是导入的别人的作品，不会导出。`);
    };

    /** 吧台每格已放的材料实体（一格可能叠了多件，按顺序取全） */
    const slotMaterials = useMemo(() => {
        const map: Partial<Record<MixMaterialKind, MixMaterial[]>> = {};
        for (const kind of MIX_SLOT_ORDER) {
            const list: MixMaterial[] = [];
            for (const entry of mixSlotEntries(barSlots, kind)) {
                const found = getMixBuiltin(entry.materialId) ?? cabinet.find((m) => m.id === entry.materialId) ?? null;
                if (found && found.kind === kind) list.push(found);
            }
            if (list.length) map[kind] = list;
        }
        return map;
    }, [barSlots, cabinet]);

    /** 本杯小票里勾了「记住」的项：变量条件的可选项就是这些 */
    const barVarNames = useMemo(() => {
        const names: string[] = [];
        for (const material of slotMaterials.ticket ?? []) {
            if (material.kind !== "ticket") continue;
            for (const item of material.vars ?? []) {
                const name = item.name.trim();
                if (name && !names.includes(name)) names.push(name);
            }
        }
        return names;
    }, [slotMaterials]);

    const handleWheelScroll = useCallback(() => {
        const el = wheelRef.current;
        if (!el) return;
        const center = el.scrollLeft + el.clientWidth / 2;
        let best = 0;
        let bestDist = Infinity;
        Array.from(el.children).forEach((child, i) => {
            const c = child as HTMLElement;
            const mid = c.offsetLeft + c.offsetWidth / 2;
            const dist = Math.abs(mid - center);
            if (dist < bestDist) { bestDist = dist; best = i; }
        });
        setWheelIndex(best);
    }, []);

    /**
     * 存进配方的槽位：吧台上除了面具以外全部照存（顺序、触发条件都在 entry 里）。
     * 面具是每局自己挑的，配方里原来是什么就留什么——吧台上换的面具只管这一局。
     */
    const slotsToKeep = (keepPersona?: MixSlotEntry[]): Partial<Record<MixMaterialKind, MixSlotEntry[]>> => {
        const { persona: _persona, ...rest } = barSlots;
        return keepPersona?.length ? { ...rest, persona: keepPersona } : rest;
    };

    const handleBrew = () => {
        if (!mixSlotEntries(barSlots, "character").length) {
            showToast("先给第一槽挑一张角色卡。");
            return;
        }
        // 存回原杯模式：不弹起名，直接覆写被装载的那杯（imported 与署名原样保留），然后直接开局
        if (barEditing) {
            // 从库里重读一次：装载之后改过名、发布过，都以库里那份为准
            const base = getMixRecipe(barEditing.id) ?? barEditing;
            const saved: MixRecipe = { ...base, slots: slotsToKeep(mixSlotEntries(base.slots, "persona")), updatedAt: Date.now() };
            saveMixRecipe(saved);
            setBarSlots({});
            setBarEditing(null);
            refresh();
            setBarTab("mine");
            showToast(`已存回「${saved.name}」。`);
            // 这一局用吧台上的全部搭配开（包括这次挑的面具）
            handleStartRecipe({ ...saved, slots: { ...barSlots } });
            return;
        }
        const character = slotMaterials.character?.[0];
        setRecipeName(character ? `${character.name}特调` : "我的特调");
        setNameSheetOpen(true);
    };

    const handleSaveRecipe = () => {
        const name = recipeName.trim();
        if (!name) {
            showToast("给这杯特调起个名字。");
            return;
        }
        const recipe: MixRecipe = {
            id: createMixId("mixrec"),
            name,
            slots: slotsToKeep(),
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
        saveMixRecipe(recipe);
        setNameSheetOpen(false);
        setBarSlots({});
        refresh();
        setBarTab("mine");
        showToast(`「${name}」已存进我的配方。`);
        // 存完直接开局，这一局带上吧台上挑的面具
        handleStartRecipe({ ...recipe, slots: { ...barSlots } });
    };

    const handleStartRecipe = (recipe: MixRecipe) => {
        const characterId = mixSlotFirstId(recipe.slots, "character");
        const card = characterId ? getMixMaterial(characterId) : null;
        if (!card || card.kind !== "character") {
            showToast("这杯特调的角色卡已不在酒柜里。");
            return;
        }
        // 开局一律先选开场：卡上写的那几段，后面接内置的「定制开场白」「不要开场白」
        setOpeningPicker(recipe);
    };

    const startWithOpening = (recipe: MixRecipe, openingIndex: number) => {
        try {
            const session = startMixSession(recipe, { openingIndex });
            // 开局钩子在后台补一笔（初始化机括的存储与记住的值），不挡跳转
            void runMixSessionStart(session.id);
            setOpeningPicker(null);
            refresh();
            setPlaying(session.id);
        } catch (error) {
            showToast(error instanceof Error ? error.message : "开局失败");
        }
    };

    const [sharing, setSharing] = useState(false);
    const importFileRef = useRef<HTMLInputElement | null>(null);
    const editorFileRef = useRef<HTMLInputElement | null>(null);
    // 换 key 强制重挂编辑器：表单各字段只在挂载时按 initial 初始化一次
    const [editorSeq, setEditorSeq] = useState(0);

    /**
     * 「上传替换」从文件里挑哪一件：只认同一种的；有好几件时先认同名的，没有同名的才用第一件。
     * 一件都没有就提示一声，返回 null。
     */
    const pickReplacement = (materials: MixMaterial[], kind: MixMaterialKind, name?: string): MixMaterial | null => {
        const sameKind = materials.filter((m) => m.kind === kind);
        if (sameKind.length === 0) {
            const kinds = [...new Set(materials.map((m) => MIX_KIND_LABELS[m.kind]))];
            showToast(`这个文件里没有${MIX_KIND_LABELS[kind]}${kinds.length ? `，只有${kinds.join("、")}` : ""}。`);
            return null;
        }
        return sameKind.find((m) => m.name === name) ?? sameKind[0];
    };

    /**
     * 编辑器里的「上传替换」：用文件内容替掉表单，但身份与云端关联留在原件上——
     * id 不变，保存后覆盖同一条；已上架的那条也还认得它，点更新仍是覆盖而不是另发。
     */
    const handleEditorReplace = async (file: File | undefined) => {
        if (!file || !editor) return;
        try {
            const isPng = file.type === "image/png" || /\.png$/i.test(file.name);
            const materials = isPng
                ? parseMixMaterialsFromPng(await file.arrayBuffer())
                : parseMixMaterialsFromJson(await file.text());
            // 一件都认不出时解析函数自己会抛错，所以走到这里 materials 一定非空
            const picked = pickReplacement(materials, editor.kind, editor.initial?.name);
            if (!picked) return;
            const keep = editor.initial;
            const apply = () => {
                setEditor({
                    kind: editor.kind,
                    initial: keep
                        ? {
                            ...picked,
                            id: keep.id,
                            createdAt: keep.createdAt,
                            publishedId: keep.publishedId,
                            publishedAt: keep.publishedAt,
                            author: keep.author,
                            authorAvatar: keep.authorAvatar,
                        } as MixMaterial
                        : picked,
                });
                setEditorSeq((n) => n + 1);
                showToast(`表单已换成「${picked.name}」的内容，还没保存。`);
            };
            // 编辑器里上传的文件带信任模式：和酒柜导入同一道明示，别让这条路绕过去
            if (picked.kind === "mechanism" && picked.trusted === true) {
                setConfirm({
                    title: "这个文件是信任模式的机括",
                    body: <>「{picked.name}」的代码<b>会直接在对局页面里运行，不进沙盒</b>：能画进正文、能联网，也能读写这台小手机上的数据。<br />只在你信任来源时载入。</>,
                    confirmText: "我知道，载入",
                    run: apply,
                });
                return;
            }
            apply();
        } catch (error) {
            showToast(error instanceof Error ? error.message : "读取失败");
        }
    };

    /**
     * 导入的别人的角色卡正文封着、进不了编辑器，「上传替换」就直接换掉柜里这一张：
     * id、署名、imported 都留着，用到它的配方和对局不用重放，内容照旧看不了改不了。
     * 这种卡多半是跟着配方文件来的，所以配方文件也认，从里面挑出角色卡。
     */
    const handleSealedCardReplace = async (target: MixMaterial, file: File | undefined) => {
        if (!file) return;
        try {
            const isPng = file.type === "image/png" || /\.png$/i.test(file.name);
            const text = isPng ? "" : await file.text();
            const materials = isPng
                ? parseMixMaterialsFromPng(await file.arrayBuffer())
                : parseMixRecipeFile(text)?.materials ?? parseMixMaterialsFromJson(text);
            const picked = pickReplacement(materials, "character", target.name);
            if (!picked) return;
            setConfirm({
                title: "更新这张角色卡？",
                body: <>「{target.name}」会整份换成文件里的{picked.name === target.name ? "那一份" : `「${picked.name}」`}。<br />用到它的配方和对局不用重新放，下一轮就是新的。</>,
                confirmText: "更新",
                run: () => {
                    const keep = getMixMaterial(target.id) ?? target;
                    saveMixMaterial(withKeptMixCover({
                        ...picked,
                        id: keep.id,
                        createdAt: keep.createdAt,
                        author: keep.author || picked.author,
                        authorAvatar: keep.authorAvatar,
                        imported: true,
                    } as MixMaterial));
                    setDetail(getMixMaterial(keep.id));
                    refresh();
                    showToast(`「${picked.name}」已更新。`);
                },
            });
        } catch (error) {
            showToast(error instanceof Error ? error.message : "读取失败");
        }
    };

    const handleImportFile = async (file: File | undefined) => {
        if (!file) return;
        try {
            const isPng = file.type === "image/png" || /\.png$/i.test(file.name);
            if (!isPng) {
                // 配方文件（整杯打包）：配方与材料按他人作品落库——搭配可换、内容不可改、不能发布
                const pack = parseMixRecipeFile(await file.text());
                if (pack) {
                    const finishPack = () => setImporting({
                        title: `导入配方「${pack.recipe.name}」`,
                        name: mixFolderNameFromFile(file.name) || pack.recipe.name,
                        materials: pack.materials,
                        scopes: [...new Set<MixFolderScope>(pack.materials.filter((m) => m.kind !== "character").map((m) => m.kind)), "recipe"],
                        run: (folder) => {
                            showToast(importMixRecipePack(pack));
                            // 柜里已经有自己原件的那几件（没有被这份盖掉）留在原处
                            const landed = pack.materials.filter((m) => m.kind !== "character" && getMixMaterial(m.id)?.imported)
                                .map((m): MixFolderItem => ({ id: m.id, scope: m.kind }));
                            fileMixItems(getMixRecipe(pack.recipe.id)?.imported ? [...landed, { id: pack.recipe.id, scope: "recipe" }] : landed, folder);
                            refresh();
                        },
                    });
                    // 整杯打包里夹着信任模式的机括：和单件导入一样，入柜前明示
                    const trustedInPack = mixTrustedMechanismNames(pack.materials);
                    if (trustedInPack.length) {
                        setConfirm({
                            title: "这杯配方里有信任模式的机括",
                            body: <>{trustedInPack.map((n) => `「${n}」`).join("、")}的代码<b>会直接在对局页面里运行，不进沙盒</b>：能画进正文、能联网，也能读写这台小手机上的数据。<br />只在你信任来源时导入。</>,
                            confirmText: "我知道，导入",
                            run: finishPack,
                        });
                        return;
                    }
                    finishPack();
                    return;
                }
            }
            const materials = isPng
                ? parseMixMaterialsFromPng(await file.arrayBuffer())
                : parseMixMaterialsFromJson(await file.text());
            const filed = materials.filter((m) => m.kind !== "character").map((m): MixFolderItem => ({ id: m.id, scope: m.kind }));
            const land = (folder: string | null) => {
                materials.forEach(saveMixMaterial);
                if (folder) fileMixItems(filed, folder);
                refresh();
                showToast(materials.length > 1 ? `已导入 ${materials.length} 件材料。` : `「${materials[0].name}」已入柜。`);
            };
            // 好几件才问放哪；只有一件就放在正看着的地方
            const finish = () => (materials.length > 1 && filed.length
                ? setImporting({ title: `导入 ${materials.length} 件`, name: mixFolderNameFromFile(file.name), materials, scopes: [...new Set(filed.map((item) => item.scope))], run: land })
                : land(filed[0]?.scope === openFolder?.scope ? openFolder?.name ?? null : null));
            // 文件里带信任模式的机括：入柜前明示（它不进沙盒，能碰本机数据）
            const trustedOnes = mixTrustedMechanismNames(materials);
            if (trustedOnes.length) {
                setConfirm({
                    title: "文件里有信任模式的机括",
                    body: <>{trustedOnes.map((n) => `「${n}」`).join("、")}的代码<b>会直接在对局页面里运行，不进沙盒</b>：能画进正文、能联网，也能读写这台小手机上的数据。<br />只在你信任来源时导入。</>,
                    confirmText: "我知道，导入",
                    run: finish,
                });
                return;
            }
            finish();
        } catch (error) {
            showToast(error instanceof Error ? error.message : "导入失败");
        }
    };

    const handleShareMaterial = async (material: MixMaterial) => {
        if (sharing) return;
        setSharing(true);
        showStickyToast(`「${material.name}」上传中…`);
        try {
            if (material.publishedId) {
                await updateHallMaterial(material.publishedId, material);
                markMixMaterialSynced(material.id, material.publishedId);
                refresh();
                showToast(`酒材页上的「${material.name}」已更新。`);
            } else {
                const entry = await shareHallMaterial(material);
                // 记住线上身份，之后改了本地就能推更新，也不会重复发布出一堆同名卡
                markMixMaterialSynced(material.id, entry.id);
                refresh();
                showToast(`「${material.name}」已分享到酒材页。`);
            }
        } catch (error) {
            if (error instanceof MixHallGoneError) {
                clearMixMaterialPublished(material.id);
                refresh();
                showToast("它已经从酒材页下架了，可以重新分享一次。");
            } else {
                showToast(error instanceof Error ? error.message : "分享失败");
            }
        } finally {
            setSharing(false);
        }
    };

    /**
     * 配方分享计划：配方线上只存"槽位引用"，材料各自以酒材页条目为身份。
     * - 官方出厂件：人人本地都有，builtin 引用，不上架；
     * - 从酒材页入柜的别人材料（id 就是线上 id）：直接引用；
     * - 自己的材料：没上架的要先上架（toPublish），改过没同步的要先推更新（toSync）；
     * - 旧版"随配方连料入柜"的材料线上没有条目，没法引用（blockers）。
     */
    const planShareRecipe = (recipe: MixRecipe) => {
        // 保留「条目 ↔ 材料」的配对：分享出去时顺序与生效条件都要跟着走
        const pairs = MIX_SLOT_ORDER
            .flatMap((k) => mixSlotEntries(recipe.slots, k)
                .map((entry) => {
                    const material = getMixBuiltin(entry.materialId) ?? cabinet.find((m) => m.id === entry.materialId) ?? null;
                    return material ? { entry, material } : null;
                }))
            .filter((pair): pair is { entry: MixSlotEntry; material: MixMaterial } => Boolean(pair));
        const materials = pairs.map((pair) => pair.material);
        const character = materials.find((m) => m.kind === "character");
        const own = materials.filter((m) => !isMixBuiltinId(m.id) && !m.imported);
        return {
            pairs,
            materials,
            character: character && character.kind === "character" ? character : null,
            toPublish: own.filter((m) => !m.publishedId),
            toSync: own.filter((m) => mixCloudState(m) === "dirty"),
            blockers: materials.filter((m) => m.imported && !m.id.startsWith("mxi_")),
        };
    };

    const handleShareRecipe = async (recipe: MixRecipe) => {
        if (sharing) return;
        const plan = planShareRecipe(recipe);
        if (!plan.character) {
            showToast("这杯特调缺角色卡，没法分享。");
            return;
        }
        setSharing(true);
        showStickyToast(`「${recipe.name}」上传中…`);
        try {
            // 第一步：把自己的材料推上云端——没上架的上架，改过的同步（云端丢失就重新上架）
            for (const material of plan.materials) {
                if (isMixBuiltinId(material.id) || material.imported) continue;
                if (!material.publishedId || mixCloudState(material) === "dirty") {
                    showStickyToast(`「${material.name}」上传中…`);
                }
                if (!material.publishedId) {
                    const entry = await shareHallMaterial(material);
                    markMixMaterialSynced(material.id, entry.id);
                } else if (mixCloudState(material) === "dirty") {
                    try {
                        await updateHallMaterial(material.publishedId, material);
                        markMixMaterialSynced(material.id, material.publishedId);
                    } catch (error) {
                        if (!(error instanceof MixHallGoneError)) throw error;
                        const entry = await shareHallMaterial(material);
                        markMixMaterialSynced(material.id, entry.id);
                    }
                }
            }
            // 第二步：拿到最新的 publishedId 映射，拼出引用数组
            const fresh = loadMixCabinet();
            // 顺序 = pairs 的顺序（按槽位、格内自上而下），生效条件随件带上
            const parts = plan.pairs.map(({ entry, material }) => {
                const when = entry.when;
                const base = isMixBuiltinId(material.id)
                    ? { id: material.id, kind: material.kind, name: material.name, builtin: true as const }
                    : material.imported
                        ? { id: material.id, kind: material.kind, name: material.name }
                        : { id: fresh.find((m) => m.id === material.id)?.publishedId ?? material.publishedId ?? material.id, kind: material.kind, name: material.name };
                return when ? { ...base, when } : base;
            });
            showStickyToast(`「${recipe.name}」配方上传中…`);
            const character = plan.character;
            const input = {
                name: recipe.name,
                cover: character.cover ?? "",
                charName: character.charName,
                partNames: plan.materials.filter((m) => m.kind !== "character").map((m) => m.name).slice(0, 8),
                parts,
            };
            if (recipe.publishedId) {
                await updateHallRecipe(recipe.publishedId, input);
                markMixRecipeSynced(recipe.id, recipe.publishedId);
                refresh();
                showToast(`配方页上的「${recipe.name}」已更新，材料已同步。`);
            } else {
                const entry = await shareHallRecipe(input);
                markMixRecipeSynced(recipe.id, entry.id);
                refresh();
                showToast(`「${recipe.name}」已分享到配方页。`);
            }
        } catch (error) {
            if (error instanceof MixHallGoneError) {
                clearMixRecipePublished(recipe.id);
                refresh();
                showToast("它已经从配方页下架了，可以重新分享一次。");
            } else {
                refresh(); // 材料可能已部分上架成功，把徽章刷出来
                showToast(error instanceof Error ? error.message : "分享失败");
            }
        } finally {
            setSharing(false);
        }
    };

    const handleDeleteMaterial = (material: MixMaterial) => {
        if (!deleteMixMaterial(material.id)) {
            showToast("官方出厂件不能删除。");
            return;
        }
        setDetail(null);
        refresh();
        showToast(`「${material.name}」已移出酒柜。`);
    };

    // ── 对局画面全屏接管 ──
    if (playing) {
        return (
            <div className="mixology-app">
                <SessionCustomCSS css={appCss} scope=".mixology-app" nightKey={nightSlotKeys.mixology} />
                <MixologyGame
                    sessionId={playing}
                    onBack={() => { setPlaying(null); refresh(); }}
                    onToast={showToast}
                />
                {confirm ? (
                <MixConfirm
                    title={confirm.title}
                    body={confirm.body}
                    confirmText={confirm.confirmText}
                    tone={confirm.tone}
                    onConfirm={() => { const run = confirm.run; setConfirm(null); run(); }}
                    onCancel={() => setConfirm(null)}
                />
            ) : null}

            {toast ? <div className="mix-toast">{toast}</div> : null}
            </div>
        );
    }

    const openingCardId = openingPicker ? mixSlotFirstId(openingPicker.slots, "character") : undefined;
    const openingCard = openingCardId ? getMixMaterial(openingCardId) : null;

    // 酒柜详情里的评论区：自己发布过的（publishedId）或从酒材页整件入柜的
    // （imported 且 id 就是线上 id，前缀 mxi_）能对上线上条目；随配方连料入柜的
    // 材料 id 是作者本地 id，线上没有对应条目，不显示评论区。
    const pickedCount = (kind: MixMaterialKind) => (tab === "cabinet" && selecting ? pickedMaterials.filter((m) => m.kind === kind).length : 0);
    const detailHallId = detail && hallOn
        ? detail.publishedId ?? (detail.imported && detail.id.startsWith("mxi_") ? detail.id : null)
        : null;

    return (
        <div className="mixology-app">
            <SessionCustomCSS css={appCss} scope=".mixology-app" nightKey={nightSlotKeys.mixology} />
            <div className="mix-header">
                <button type="button" className="mix-icon-btn" onClick={openFolder ? leaveFolder : onClose} aria-label={openFolder ? "返回" : "关闭"}><ChevronLeft size={20} /></button>
                <div className="mix-header-title">{openFolder ? openFolder.name : <>独家<em>特调</em></>}</div>
                {openFolder ? (
                    <button type="button" className="mix-icon-btn" onClick={() => setFolderMenu(openFolder)} aria-label="文件夹操作" title="文件夹操作"><MoreHorizontal size={18} /></button>
                ) : null}
                {/* 酒柜页头部已经挤满（资料/连接器/导入），界面外观入口放在其余各页 */}
                {tab !== "cabinet" && !openFolder ? (
                    <button type="button" className="mix-icon-btn mix-header-css" onClick={() => setCssOpen(true)} aria-label="界面外观" title="界面外观：自定义独家特调的样式"><Palette size={17} /></button>
                ) : null}
                {(tab === "bar" || tab === "games") && !openFolder ? (
                    <button type="button" className="mix-icon-btn mix-header-settings" onClick={() => setSettingsOpen(true)} aria-label="设置" title="设置"><Settings size={17} /></button>
                ) : null}
                {tab === "cabinet" ? (
                    <>
                        {hallOn && !openFolder ? (
                        <button
                            type="button"
                            className="mix-profile-chip"
                            onClick={() => {
                                setProfileName(profile.name ?? "");
                                setProfileAvatar(profile.avatar ?? "");
                                setProfileOpen(true);
                            }}
                            title="创作者资料：发布到酒材/配方页时的署名与头像"
                        >
                            <AuthorAvatar name={profile.name || "我"} avatar={profile.avatar} size={32} />
                            <span className="mix-profile-name">{profile.name || "起个笔名"}</span>
                            <Pencil size={12} />
                        </button>
                        ) : null}
                        {openFolder ? null : (
                        <button type="button" className="mix-icon-btn" onClick={() => setConnectorsOpen(true)} aria-label="连接器" title="连接器：给机括用的外部接口"><Plug size={17} /></button>
                        )}
                        <button type="button" className="mix-icon-btn" onClick={() => importFileRef.current?.click()} aria-label="导入材料" title="从文件导入"><Upload size={17} /></button>
                    </>
                ) : null}
                {tab === "menu" || tab === "hall" ? (
                    <>
                        <div className="mix-scope-toggle" role="tablist" aria-label="范围切换">
                            <button type="button" data-active={hallScope === "all" ? "true" : undefined} onClick={() => setHallScope("all")}>大厅</button>
                            <button type="button" data-active={hallScope === "mine" ? "true" : undefined} onClick={() => setHallScope("mine")}>我的发布</button>
                        </div>
                        <button
                            type="button"
                            className="mix-icon-btn"
                            onClick={() => setHallReload((n) => n + 1)}
                            disabled={hallLoading}
                            aria-label="刷新"
                            title="刷新"
                        >
                            <RefreshCw size={17} className={hallLoading ? "mix-spin" : undefined} />
                        </button>
                    </>
                ) : null}
            </div>

            {/* TAG 行在滚动容器之外：真固定，橡皮筋回弹只作用下面的内容区 */}
            {tab === "menu" || tab === "cabinet" ? (
                <div className="mix-topbar">
                    <div className="mix-chip-row">
                        {MIX_SLOT_ORDER.map((kind) => {
                            const active = (tab === "menu" ? hallKind : cabinetKind) === kind;
                            return (
                                <button
                                    type="button"
                                    className="mix-chip"
                                    data-two-line="true"
                                    data-active={active ? "true" : undefined}
                                    onClick={() => (tab === "menu" ? setHallKind(kind) : switchCabinetKind(kind))}
                                    key={kind}
                                >
                                    <span>{MIX_KIND_LABELS[kind]}</span>
                                    <small>{pickedCount(kind) ? `已选 ${pickedCount(kind)}` : MIX_KIND_SECTION_LABELS[kind]}</small>
                                </button>
                            );
                        })}
                    </div>
                </div>
            ) : null}

            <div className="mix-body" ref={bodyRef} data-fill={tab === "bar" && barTab === "create" ? "true" : undefined}>
                {tab === "menu" ? (
                    <MixologyHall mode="menu" kind={hallKind} scope={hallScope} onToast={showToast} onImported={refresh} reloadToken={hallReload} onLoadingChange={setHallLoading} onEditLocal={openLocalEditor} />
                ) : null}

                {tab === "hall" ? (
                    <MixologyHall mode="hall" scope={hallScope} onToast={showToast} onImported={refresh} reloadToken={hallReload} onLoadingChange={setHallLoading} onEditLocal={openLocalEditor} />
                ) : null}

                {tab === "bar" ? (
                    <>
                        <div className="mix-subtabs">
                            <button type="button" data-active={barTab === "create" ? "true" : undefined} onClick={() => setBarTab("create")}>创建配方</button>
                            <button type="button" data-active={barTab === "mine" ? "true" : undefined} onClick={() => setBarTab("mine")}>
                                我的配方{recipes.length ? ` · ${recipes.length}` : ""}
                            </button>
                        </div>
                    {barTab === "create" ? (
                    <div className="mix-bar-stage" data-centered="true">
                        <div className="mix-bar-hint">左右滑动切换槽位 · 点击槽位选材料 · 一格可以叠多件</div>
                        <div className="mix-wheel" ref={wheelRef} onScroll={handleWheelScroll}>
                            {MIX_SLOT_ORDER.map((kind) => {
                                const stack = slotMaterials[kind] ?? [];
                                const chosen = stack[0];
                                const extra = stack.length - 1;
                                return (
                                    <div
                                        className="mix-slot"
                                        data-filled={chosen ? "true" : undefined}
                                        key={kind}
                                        // 空格子直接进选料（少点一下）；已有料的进这一格的编辑，能叠、能排序、能设条件
                                        onClick={() => (chosen ? setSlotEditor(kind) : setSlotPicker(kind))}
                                    >
                                        <div className="mix-slot-kind">
                                            <b>{MIX_KIND_LABELS[kind]}</b>
                                            {kind === "character"
                                                ? <i className="mix-slot-required">必选</i>
                                                : <i>可留空</i>}
                                        </div>
                                        <div className="mix-slot-body">
                                            {chosen ? (
                                                <>
                                                    {chosen.kind === "character" && chosen.cover ? (
                                                        // eslint-disable-next-line @next/next/no-img-element
                                                        <img className="mix-slot-cover" src={chosen.cover} alt={chosen.name} />
                                                    ) : (
                                                        <div className="mix-slot-glyph"><MixKindAvatar kind={kind} avatar={chosen.kind === "persona" ? chosen.cover : undefined} size={34} avatarSize={96} /></div>
                                                    )}
                                                    <div className="mix-slot-name">{chosen.name}{extra > 0 ? ` +${extra}` : ""}</div>
                                                    {stack.length > 1 ? (
                                                        <div className="mix-slot-stack">
                                                            {mixSlotEntries(barSlots, kind).map((entry, i) => {
                                                                const mat = stack[i];
                                                                if (!mat) return null;
                                                                return (
                                                                    <span className="mix-slot-stack-item" key={`${entry.materialId}-${i}`}>
                                                                        {mat.name}
                                                                        <i>{describeMixCondition(entry.when)}</i>
                                                                    </span>
                                                                );
                                                            })}
                                                        </div>
                                                    ) : chosen.hook ? (
                                                        <div className="mix-slot-hook">{chosen.hook}</div>
                                                    ) : null}
                                                    {stack.length === 1 && mixSlotEntries(barSlots, kind)[0]?.when ? (
                                                        <div className="mix-slot-when">{describeMixCondition(mixSlotEntries(barSlots, kind)[0].when)}</div>
                                                    ) : null}
                                                </>
                                            ) : (
                                                <>
                                                    <div className="mix-slot-plus"><Plus size={26} /></div>
                                                    <div className="mix-slot-empty-text">从酒柜里挑一件{MIX_KIND_LABELS[kind]}</div>
                                                </>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                        <div className="mix-wheel-dots">
                            {MIX_SLOT_ORDER.map((kind, i) => (
                                <span className="mix-wheel-dot" data-active={i === wheelIndex ? "true" : undefined} key={kind} />
                            ))}
                        </div>
                        <button type="button" className="mix-brew-btn" onClick={handleBrew} disabled={!mixSlotEntries(barSlots, "character").length}>
                            <Martini size={17} />调 配
                        </button>
                    </div>
                    ) : openFolder && recipesView.items.length === 0 ? (
                            <div className="mix-empty" style={{ paddingTop: 70 }}>
                                <Wine size={32} strokeWidth={1.4} />
                                这个文件夹还空着——
                                <br />
                                在配方的 ⋯ 里点「移到文件夹」放进来。
                            </div>
                        ) : recipes.length === 0 && !recipesView.groups.length ? (
                            <div className="mix-empty" style={{ paddingTop: 70 }}>
                                <Wine size={32} strokeWidth={1.4} />
                                还没有保存过特调——
                                <br />
                                去「创建配方」配齐材料，按下「调配」。
                            </div>
                        ) : (
                            <>
                            {recipesView.groups.length ? (
                                <div className="mix-mat-list mix-folder-list">
                                    {recipesView.groups.map(({ folder, items }) => <MixFolderRow folder={folder} names={items.map((r) => r.name)} onOpen={() => enterFolder(folder)} onLongPress={() => setFolderMenu(folder)} key={folder.id} />)}
                                </div>
                            ) : null}
                            {recipesView.items.map((recipe) => {
                                const recipeCardId = mixSlotFirstId(recipe.slots, "character");
                                const card = recipeCardId ? cabinet.find((m) => m.id === recipeCardId) : null;
                                const parts = MIX_SLOT_ORDER
                                    .filter((k) => k !== "character")
                                    .flatMap((k) => mixSlotEntries(recipe.slots, k)
                                        .map((entry) => (getMixBuiltin(entry.materialId) ?? cabinet.find((m) => m.id === entry.materialId))?.name))
                                    .filter(Boolean);
                                // 配方的云端徽章：自己改过搭配、或任一自有材料没上架/没同步，都算"有未上架修改"
                                const cloudBadge = (() => {
                                    if (!hallOn || recipe.imported || !recipe.publishedId) return null;
                                    const partsDirty = MIX_SLOT_ORDER.some((k) => mixSlotEntries(recipe.slots, k).some((entry) => {
                                        if (isMixBuiltinId(entry.materialId)) return false;
                                        const m = cabinet.find((x) => x.id === entry.materialId);
                                        return Boolean(m) && !m!.imported && mixCloudState(m!) !== "synced";
                                    }));
                                    return mixCloudState(recipe) === "dirty" || partsDirty ? "有未上架修改" : "已上架";
                                })();
                                return (
                                    <div className="mix-recipe-card" key={recipe.id}>
                                        {card?.cover ? <div className="mix-recipe-bg" style={{ backgroundImage: `url(${card.cover})` }} /> : null}
                                        <div className="mix-recipe-main">
                                            <div className="mix-recipe-name">
                                                {recipe.name}
                                                {cloudBadge ? <span className="mix-cloud-badge" data-dirty={cloudBadge === "已上架" ? undefined : "true"}>{cloudBadge}</span> : null}
                                            </div>
                                            <div className="mix-recipe-parts">
                                                {card ? card.name : "（角色卡缺失）"}
                                                {parts.length ? ` · ${parts.join(" · ")}` : " · 素杯"}
                                            </div>
                                        </div>
                                        <div className="mix-recipe-actions">
                                            <button
                                                type="button"
                                                className="mix-round-btn"
                                                data-tone="gold"
                                                onClick={() => handleStartRecipe(recipe)}
                                                aria-label="开始对局"
                                                title="开始"
                                            >
                                                <Play size={17} fill="currentColor" />
                                            </button>
                                            <button
                                                type="button"
                                                className="mix-round-btn"
                                                onClick={() => setRecipeMenu(recipe)}
                                                aria-label="更多操作"
                                                title="更多"
                                            >
                                                <MoreHorizontal size={18} />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                            </>
                        )}
                    </>
                ) : null}

                {tab === "cabinet" ? (
                    <>
                        {cabinetView.groups.length ? (
                            <div className="mix-mat-list mix-folder-list">
                                {cabinetView.groups.map(({ folder, items }) => {
                                    const picked = selecting ? items.filter((m) => pickedIds.includes(m.id)).length : 0;
                                    return <MixFolderRow folder={folder} names={items.map((m) => m.name)} badge={picked ? `已选 ${picked}` : undefined} onOpen={() => enterFolder(folder)} onLongPress={() => setFolderMenu(folder)} key={folder.id} />;
                                })}
                            </div>
                        ) : null}
                        {cabinetView.items.length === 0 ? (cabinetView.groups.length ? null : (
                            <div className="mix-empty">
                                <Archive size={32} strokeWidth={1.4} />
                                {openFolder ? "这个文件夹" : "这一格"}还空着——
                                <br />
                                点右下角 ＋ 自建一件{MIX_KIND_LABELS[cabinetKind]}。
                            </div>
                        )) : (
                            <div className={mixKindHasCover(cabinetKind) ? "mix-waterfall" : "mix-mat-list"}>
                                {cabinetView.items.map((material) => (
                                    <MatCard
                                        kind={material.kind}
                                        name={material.name}
                                        hook={material.hook}
                                        tags={material.tags}
                                        cover={material.kind === "character" || material.kind === "persona" ? material.cover : undefined}
                                        preview={mixMatHasAutoCover(material) ? <MixMatAutoCover material={material} /> : undefined}
                                        badge={isMixBuiltinId(material.id)
                                            ? "官方"
                                            : selecting || !hallOn || material.imported || mixCloudState(material) === "local"
                                                ? undefined
                                                : mixCloudState(material) === "dirty" ? "有未上架修改" : "已上架"}
                                        author={!isMixBuiltinId(material.id) ? material.author : undefined}
                                        selected={selecting && canPick(material) ? pickedIds.includes(material.id) : undefined}
                                        dimmed={selecting && !canPick(material)}
                                        onClick={() => (selecting ? togglePicked(material) : setDetail(material))}
                                        onLongPress={selecting ? undefined : () => startSelecting(material)}
                                        key={material.id}
                                    />
                                ))}
                            </div>
                        )}
                    </>
                ) : null}

                {tab === "games" ? (
                    <>
                        <div className="mix-section-title" style={{ marginTop: 14 }}>酒局<small>{sessions.length ? `${openFolder ? sessionsView.items.length : sessions.length} 场` : ""}</small></div>
                        {sessionsView.groups.length ? (
                            <div className="mix-mat-list mix-folder-list">
                                {sessionsView.groups.map(({ folder, items }) => <MixFolderRow folder={folder} names={items.map((s) => s.note?.trim() || mixSessionLabel(s))} onOpen={() => enterFolder(folder)} onLongPress={() => setFolderMenu(folder)} key={folder.id} />)}
                            </div>
                        ) : null}
                        {openFolder && sessionsView.items.length === 0 ? (
                            <div className="mix-empty">
                                <Martini size={32} strokeWidth={1.4} />
                                这个文件夹还空着——
                                <br />
                                点对局上的铅笔放进来。
                            </div>
                        ) : sessions.length === 0 && !sessionsView.groups.length ? (
                            <div className="mix-empty">
                                <Martini size={32} strokeWidth={1.4} />
                                还没开过局——
                                <br />
                                去吧台调一杯，按「开始」。
                            </div>
                        ) : (
                            sessionsView.items.map((session) => {
                                const sessionCardId = mixSlotFirstId(session.recipe.slots, "character");
                                const card = sessionCardId ? cabinet.find((m) => m.id === sessionCardId) : null;
                                const label = mixSessionLabel(session);
                                const note = session.note?.trim();
                                return (
                                    <div className="mix-session-row" key={session.id} onClick={() => setPlaying(session.id)}>
                                        {card?.cover ? (
                                            // eslint-disable-next-line @next/next/no-img-element
                                            <img className="mix-session-ava" src={card.cover} alt={session.charName} />
                                        ) : (
                                            <div className="mix-session-ava-fallback">{session.charName.slice(0, 1)}</div>
                                        )}
                                        <div className="mix-session-info">
                                            {/* 写了备注：备注当标题，原来的「角色 · 特调名」挪到第二行 */}
                                            <div className="mix-session-name">{note || label}</div>
                                            <div className="mix-session-sub">{note ? `${label} · ` : ""}{mixRoundCount(session.turns)} 轮 · {formatMixTime(session.updatedAt)}</div>
                                        </div>
                                        <button
                                            type="button"
                                            className="mix-icon-btn"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setNoteEdit({ id: session.id, label, draft: session.note ?? "", folder: { name: folderNameOf(session.id) } });
                                            }}
                                            aria-label="编辑备注"
                                        >
                                            <Pencil size={16} />
                                        </button>
                                        <button
                                            type="button"
                                            className="mix-icon-btn"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setConfirm({
                                                    title: "删除这场酒局？",
                                                    body: <>「{mixSessionLabel(session)}」的 {mixRoundCount(session.turns)} 轮对话会一起消失，无法找回。</>,
                                                    confirmText: "删除",
                                                    tone: "danger",
                                                    run: () => { deleteMixSession(session.id); refresh(); },
                                                });
                                            }}
                                            aria-label="删除对局"
                                        >
                                            <Trash2 size={16} />
                                        </button>
                                    </div>
                                );
                            })
                        )}
                    </>
                ) : null}
            </div>

            {/* 悬浮创建按钮：必须在滚动容器之外，否则列表滚动后按钮会跟着内容坐标漂移 */}
            {tab === "cabinet" && !selecting ? (
                <button
                    type="button"
                    className="mix-fab"
                    onClick={() => setEditor({ kind: cabinetKind })}
                    aria-label={`自建一件${MIX_KIND_LABELS[cabinetKind]}`}
                    title={`自建一件${MIX_KIND_LABELS[cabinetKind]}`}
                >
                    <Plus size={24} />
                </button>
            ) : null}

            {/* 多选时底栏换成选择条，退出就换回来 */}
            {tab === "cabinet" && selecting ? (
                <div className="mix-nav mix-select-bar">
                    <button type="button" className="mix-pill-btn" data-tone="ghost" onClick={stopSelecting}>取消</button>
                    <span className="mix-select-count">已选 {pickedMaterials.length} 件</span>
                    <button type="button" className="mix-pill-btn" data-tone="ghost" disabled={pageItems.length === 0} onClick={togglePage}>{pageAllPicked ? "全不选" : "全选"}</button>
                    {/* 一件都没选也能点：先建一个空的 */}
                    <button
                        type="button"
                        className="mix-pill-btn"
                        disabled={!pickedMovable.length && (pickedMaterials.length > 0 || !folderScope || Boolean(openFolder))}
                        onClick={() => (pickedMovable.length
                            ? setMoving({ title: `放进文件夹 · ${pickedMovable.length} 件`, items: pickedMovable.map((m) => ({ id: m.id, scope: m.kind })) })
                            : setFolderCreating(folderScope))}
                    >
                        文件夹
                    </button>
                    <button type="button" className="mix-pill-btn" disabled={pickedMaterials.length === 0} onClick={() => openExport(pickedMaterials)}>导出</button>
                </div>
            ) : (
            <div className="mix-nav">
                {hallOn ? (
                    <>
                        <button type="button" className="mix-nav-btn" data-active={tab === "menu" ? "true" : undefined} onClick={() => setTab("menu")}>
                            <Wine size={19} strokeWidth={1.8} />酒材
                        </button>
                        <button type="button" className="mix-nav-btn" data-active={tab === "hall" ? "true" : undefined} onClick={() => setTab("hall")}>
                            <Users size={19} strokeWidth={1.8} />配方
                        </button>
                    </>
                ) : null}
                <button type="button" className="mix-nav-btn" data-active={tab === "bar" ? "true" : undefined} onClick={() => setTab("bar")}>
                    <Martini size={19} strokeWidth={1.8} />吧台
                </button>
                <button type="button" className="mix-nav-btn" data-active={tab === "cabinet" ? "true" : undefined} onClick={() => setTab("cabinet")}>
                    <Archive size={19} strokeWidth={1.8} />酒柜
                </button>
                <button type="button" className="mix-nav-btn" data-active={tab === "games" ? "true" : undefined} onClick={() => setTab("games")}>
                    <GlassWater size={19} strokeWidth={1.8} />对局
                </button>
            </div>
            )}

            {folderMenu ? (
                <MixFolderMenu
                    folder={folderMenu}
                    onRename={() => { setFolderRenaming(folderMenu); setFolderMenu(null); }}
                    onTogglePinned={() => { patchMixFolder(folderMenu.id, { pinned: !folderMenu.pinned }); setFolderMenu(null); refresh(); }}
                    onExport={cabinet.some((m) => m.kind !== "character" && places[m.id] === folderMenu.id && canExportMixMaterial(m))
                        ? () => {
                            const target = folderMenu;
                            setFolderMenu(null);
                            openExport(MIX_SLOT_ORDER.flatMap((kind) => (kind === "character" ? [] : cabinet.filter((m) => m.kind === kind && places[m.id] === target.id))), target.name);
                        }
                        : undefined}
                    onDelete={() => {
                        const target = folderMenu;
                        setFolderMenu(null);
                        // 空的直接删，没什么可确认的
                        if (![...cabinet, ...recipes, ...sessions].some((item) => places[item.id] === target.id)) {
                            deleteMixFolder(target.id);
                            refresh();
                            showToast(`「${target.name}」已删除。`);
                            return;
                        }
                        setConfirm({
                            title: `删除「${target.name}」？`,
                            body: <>只删文件夹，包含的{mixFolderNoun(target)}都会保留。</>,
                            confirmText: "删除",
                            tone: "danger",
                            run: () => { deleteMixFolder(target.id); refresh(); showToast(`「${target.name}」已删除，里面的都回到了外面。`); },
                        });
                    }}
                    onClose={() => setFolderMenu(null)}
                />
            ) : null}

            {folderRenaming ? (
                <MixFolderNameSheet
                    title="重命名文件夹"
                    initial={folderRenaming.name}
                    confirmText="保存"
                    onSubmit={(name) => {
                        if (folders.some((f) => f.scope === folderRenaming.scope && f.id !== folderRenaming.id && f.name === name)) {
                            showToast(`已经有一个「${name}」了。`);
                            return;
                        }
                        patchMixFolder(folderRenaming.id, { name });
                        setFolderRenaming(null);
                        refresh();
                    }}
                    onClose={() => setFolderRenaming(null)}
                />
            ) : null}

            {folderCreating ? (
                <MixFolderNameSheet
                    title="新建文件夹"
                    confirmText="新建"
                    onSubmit={(name) => {
                        const exists = folderNamesOf([folderCreating]).includes(name);
                        ensureMixFolder(name, folderCreating);
                        setFolderCreating(null);
                        refresh();
                        showToast(exists ? `已经有一个「${name}」了。` : `已新建「${name}」。`);
                    }}
                    onClose={() => setFolderCreating(null)}
                />
            ) : null}

            {moving ? (
                <MixFolderMoveSheet
                    title={moving.title}
                    folders={folderNamesOf(moving.items.map((item) => item.scope)).map((name) => {
                        const ids = folders.filter((f) => f.name === name && moving.items.some((item) => item.scope === f.scope)).map((f) => f.id);
                        return { name, count: [...cabinet, ...recipes].filter((item) => ids.includes(places[item.id])).length };
                    })}
                    from={moving.items.map((item) => folderNameOf(item.id))}
                    onMove={handleMove}
                    onClose={() => setMoving(null)}
                />
            ) : null}

            {importing ? (
                <MixImportSheet
                    title={importing.title}
                    materials={importing.materials}
                    name={importing.name}
                    names={folderNamesOf(importing.scopes)}
                    onImport={(folder) => { const run = importing.run; setImporting(null); run(folder); }}
                    onClose={() => setImporting(null)}
                />
            ) : null}

            {exporting ? (
                <MixExportSheet
                    materials={exporting.materials}
                    suggestedName={exporting.name}
                    profile={profile}
                    onProfile={setProfile}
                    onClose={() => setExporting(null)}
                    onToast={showToast}
                />
            ) : null}

            {/* 材料详情 */}
            {detail ? (
                <div className="mix-sheet-mask" onClick={() => setDetail(null)}>
                    <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                        {detail.kind === "character" && detail.cover ? (
                            <div className="mix-sheet-backdrop" style={{ backgroundImage: `url(${detail.cover})` }} />
                        ) : null}
                        <div className="mix-sheet-head">
                            <div className="mix-sheet-title">
                                {detail.name}
                                {isMixBuiltinId(detail.id) ? <span className="mix-mat-badge" style={{ marginLeft: 6 }}>官方</span> : null}
                                {hallOn && !isMixBuiltinId(detail.id) && !detail.imported && mixCloudState(detail) !== "local" ? (
                                    <span className="mix-cloud-badge" data-dirty={mixCloudState(detail) === "dirty" ? "true" : undefined}>
                                        {mixCloudState(detail) === "dirty" ? "有未上架修改" : "已上架"}
                                    </span>
                                ) : null}
                            </div>
                            {!detail.imported ? (
                                <button
                                    type="button"
                                    className="mix-icon-btn"
                                    onClick={() => {
                                        // 复制＝断开云端关联的新件：基于原件继续改，不影响已上架的版本
                                        const { publishedId: _p, publishedAt: _a, imported: _i, ...rest } = detail;
                                        const now = Date.now();
                                        const dup = { ...rest, id: createMixId("mixmat"), name: `${detail.name} 副本`, createdAt: now, updatedAt: now } as MixMaterial;
                                        saveMixMaterial(dup);
                                        if (places[detail.id]) moveToMixFolder([dup.id], places[detail.id]);
                                        setDetail(null);
                                        refresh();
                                        showToast(`已复制为「${dup.name}」，不关联云端。`);
                                    }}
                                    aria-label="复制一份（不关联云端）"
                                    title="复制一份（不关联云端）"
                                >
                                    <Copy size={16} />
                                </button>
                            ) : null}
                            {/* 导入的别人的作品（全部种类）：不能导出、不能编辑、不能二次发布——只能删除或入柜再取。
                                与应用市场同规矩；正文封存仅角色卡（isSealedMaterial），但操作限制对所有导入件生效 */}
                            {!detail.imported ? (
                                <>
                                    <button
                                        type="button"
                                        className="mix-icon-btn"
                                        onClick={() => { void exportMixMaterial(detail).catch((err) => showToast(err instanceof Error ? err.message : "导出失败")); }}
                                        aria-label="导出 JSON"
                                        title="导出 JSON"
                                    >
                                        <Download size={16} />
                                    </button>
                                    <button
                                        type="button"
                                        className="mix-icon-btn"
                                        onClick={() => { void exportMixMaterialPng(detail).catch((err) => showToast(err instanceof Error ? err.message : "导出失败")); }}
                                        aria-label="导出 PNG 卡"
                                        title="导出 PNG 卡（图即是卡）"
                                    >
                                        <ImageDown size={16} />
                                    </button>
                                </>
                            ) : null}
                            {/* 官方件不可改：想改就复制一份自建的——进酒柜、直接打开编辑器 */}
                            {isMixBuiltinId(detail.id) ? (
                                <button
                                    type="button"
                                    className="mix-icon-btn"
                                    onClick={() => {
                                        const now = Date.now();
                                        const copy = {
                                            ...detail,
                                            id: createMixId("mixmat"),
                                            name: `${detail.name.replace(/^官方\s*·\s*/, "")} 副本`,
                                            author: undefined,
                                            tags: (detail.tags ?? []).filter((t) => t !== "官方"),
                                            publishedId: undefined,
                                            publishedAt: undefined,
                                            imported: undefined,
                                            createdAt: now,
                                            updatedAt: now,
                                        } as MixMaterial;
                                        saveMixMaterial(copy);
                                        refresh();
                                        setDetail(null);
                                        setEditor({ kind: copy.kind, initial: copy });
                                        showToast(`已复制为自建材料「${copy.name}」，可以随意改了。`);
                                    }}
                                    aria-label="复制为自建"
                                    title="复制为自建：得到一份可编辑的副本"
                                >
                                    <Copy size={16} />
                                </button>
                            ) : null}
                            {!isMixBuiltinId(detail.id) && !detail.imported ? (
                                <>
                                    {hallOn ? (
                                    <button
                                        type="button"
                                        className="mix-icon-btn"
                                        onClick={() => setConfirm(detail.publishedId ? {
                                            title: "更新酒材页上的版本？",
                                            body: <>会把「{detail.name}」在酒材页上的内容替换成现在这一份。<br />点赞、入柜数与评论都会保留。</>,
                                            confirmText: "更新",
                                            run: () => { const t = detail; setDetail(null); void handleShareMaterial(t); },
                                        } : {
                                            title: mixKindRunsActiveCode(detail.kind) ? "把这件机括发出去？" : "分享到酒材页？",
                                            body: mixKindRunsActiveCode(detail.kind) ? (
                                                <>「{detail.name}」将出现在酒材页上，别人下载后<b>它的代码会在对方的对局里按轮执行</b>——能改写对方发出去的话、改写看到的正文、以对方的身份发言。<br />请确认这份代码是你自己写的、你清楚它做了什么。</>
                                            ) : (
                                                <>「{detail.name}」将出现在酒材页上，<b>其他人能看到它的完整内容</b>，也能加进自己的酒柜。<br />不想公开就先别发。</>
                                            ),
                                            confirmText: "分享",
                                            run: () => { const t = detail; setDetail(null); void handleShareMaterial(t); },
                                        })}
                                        disabled={sharing}
                                        aria-label={detail.publishedId ? "更新酒材页上的版本" : "分享到酒材页"}
                                        title={detail.publishedId ? "更新酒材页上的版本" : "分享到酒材页"}
                                    >
                                        {detail.publishedId ? <RefreshCw size={16} /> : <Share2 size={16} />}
                                    </button>
                                    ) : null}
                                    <button type="button" className="mix-icon-btn" onClick={() => { setEditor({ kind: detail.kind, initial: detail }); setDetail(null); }} aria-label="编辑"><Pencil size={16} /></button>
                                </>
                            ) : null}
                            {detail.imported && detail.kind === "character" ? (
                                <>
                                    <button
                                        type="button"
                                        className="mix-icon-btn"
                                        onClick={() => detailCardRef.current?.click()}
                                        aria-label="上传替换"
                                        title="上传文件更新这张卡（JSON / PNG 卡 / 配方文件）"
                                    >
                                        <Upload size={16} />
                                    </button>
                                    <input
                                        ref={detailCardRef}
                                        type="file"
                                        accept="application/json,.json,image/png,.png"
                                        style={{ display: "none" }}
                                        onChange={(e) => { void handleSealedCardReplace(detail, e.target.files?.[0]); e.target.value = ""; }}
                                    />
                                    <button
                                        type="button"
                                        className="mix-icon-btn"
                                        onClick={() => detailCoverRef.current?.click()}
                                        aria-label={detail.cover ? "换封面" : "加封面"}
                                        title={detail.cover ? "换封面（只改你这里，内容仍然改不了）" : "加封面（只改你这里，内容仍然改不了）"}
                                    >
                                        <ImagePlus size={16} />
                                    </button>
                                    <input
                                        ref={detailCoverRef}
                                        type="file"
                                        accept="image/*"
                                        style={{ display: "none" }}
                                        onChange={(e) => {
                                            const file = e.target.files?.[0];
                                            e.target.value = "";
                                            if (!file) return;
                                            const target = detail;
                                            void readCoverFile(file).then((cover) => {
                                                const fresh = getMixMaterial(target.id) ?? target;
                                                const next = { ...fresh, cover, localCover: true, updatedAt: Date.now() } as MixMaterial;
                                                saveMixMaterial(next);
                                                setDetail(next);
                                                refresh();
                                                showToast("封面已换好。");
                                            }).catch(() => showToast("封面图读取失败，请换一张试试。"));
                                        }}
                                    />
                                </>
                            ) : null}
                            {!isMixBuiltinId(detail.id) ? (
                                <button
                                    type="button"
                                    className="mix-icon-btn"
                                    onClick={() => setConfirm({
                                        title: "删除这件材料？",
                                        body: <>
                                            「{detail.name}」将从酒柜里移除，用到它的特调会缺一味。
                                            <br />
                                            {!hallOn ? "这一步不能撤销。" : detail.imported ? "之后可以再去酒材页入柜一次。" : "这一步不能撤销，只删本地，已上架的版本不受影响。"}
                                        </>,
                                        confirmText: "删除",
                                        tone: "danger",
                                        run: () => handleDeleteMaterial(detail),
                                    })}
                                    aria-label="删除"
                                >
                                    <Trash2 size={16} />
                                </button>
                            ) : null}
                            <button type="button" className="mix-icon-btn" onClick={() => setDetail(null)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body">
                            <div className="mix-author-row mix-detail-author">
                                {/* 朋友发来的文件算本地作品（照样能改），但作者写的是文件里的名字 */}
                                {detail.imported || (detail.author && detail.author !== profile.name) ? (
                                    <>
                                        <AuthorAvatar name={detail.author || "匿名调酒师"} avatar={detail.authorAvatar} />
                                        <span className="mix-author-name">@{detail.author || "匿名调酒师"}</span>
                                    </>
                                ) : (
                                    <>
                                        <AuthorAvatar name={profile.name || "我"} avatar={profile.avatar} />
                                        <span className="mix-author-name">{profile.name || "我"}</span>
                                        <span className="mix-mat-stats">发布时以创作者资料为准</span>
                                    </>
                                )}
                            </div>
                            <MixTagList tags={detail.tags} />
                            {/* 与酒材页同一套展示：角色卡点开看门面（画布/简介），设定正文进「编辑」看 */}
                            {detail.kind === "character" ? (
                                <SealedNote hook={detail.hook} canvas={(detail as MixCharacterCard).canvas} charName={(detail as MixCharacterCard).charName} />
                            ) : (
                                <MaterialDetail material={detail} />
                            )}
                            {detailHallId ? (
                                <CommentThread
                                    type="material"
                                    targetId={detailHallId}
                                    myId={myId}
                                    onToast={showToast}
                                    onCountChange={() => { /* 酒柜不落地线上评论数 */ }}
                                    requestConfirm={setConfirm}
                                />
                            ) : null}
                        </div>
                    </div>
                </div>
            ) : null}

            {/* 创作者资料编辑 */}
            {connectorsOpen ? <MixConnectorSheet onClose={() => setConnectorsOpen(false)} onToast={showToast} /> : null}
            {cssOpen ? <MixAppCssSheet onClose={() => setCssOpen(false)} onToast={showToast} /> : null}
            {settingsOpen ? <MixSettingsSheet onClose={() => setSettingsOpen(false)} /> : null}
            {profileOpen ? (
                <div className="mix-sheet-mask" onClick={() => setProfileOpen(false)}>
                    <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="mix-sheet-head">
                            <div className="mix-sheet-title">创作者资料</div>
                            <button type="button" className="mix-icon-btn" onClick={() => setProfileOpen(false)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body">
                            <div className="mix-struct-note" style={{ marginTop: 4 }}>
                                发布或更新到酒材页/配方页时，条目会展示这里的头像和笔名。笔名留空则用账号昵称。
                            </div>
                            <label className="mix-form-label">头像</label>
                            <div className="mix-cover-picker">
                                <AuthorAvatar name={profileName || profile.name || "我"} avatar={profileAvatar} size={88} />
                                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                    <button type="button" className="mix-pill-btn" onClick={() => avatarFileRef.current?.click()}>选择图片</button>
                                    {profileAvatar ? (
                                        <button type="button" className="mix-pill-btn" data-tone="ghost" onClick={() => setProfileAvatar("")}>移除</button>
                                    ) : null}
                                </div>
                                <input
                                    ref={avatarFileRef}
                                    type="file"
                                    accept="image/*"
                                    style={{ display: "none" }}
                                    onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        e.target.value = "";
                                        if (!file) return;
                                        void readAvatarFile(file)
                                            .then(setProfileAvatar)
                                            .catch(() => showToast("头像读取失败，换一张试试。"));
                                    }}
                                />
                            </div>
                            <label className="mix-form-label">笔名</label>
                            <input
                                className="mix-input"
                                value={profileName}
                                onChange={(e) => setProfileName(e.target.value)}
                                placeholder="发布时的署名，留空用账号昵称"
                                maxLength={24}
                            />
                            <div className="mix-form-footer">
                                <button type="button" className="mix-ghost-btn" onClick={() => setProfileOpen(false)}>取消</button>
                                <button
                                    type="button"
                                    className="mix-brew-btn"
                                    onClick={() => {
                                        const next: MixProfile = { name: profileName.trim() || undefined, avatar: profileAvatar || undefined };
                                        saveMixProfile(next);
                                        setProfile(next);
                                        setProfileOpen(false);
                                        showToast("创作者资料已保存，之后的发布/更新都用它。");
                                    }}
                                >
                                    保存
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            ) : null}

            {/* 编辑器 */}
            {editor ? (
                <div className="mix-sheet-mask">
                    <div className="mix-sheet" style={{ maxHeight: "92%" }}>
                        <div className="mix-sheet-head">
                            <div className="mix-sheet-title">
                                {editor.initial ? "编辑" : "自建"}{MIX_KIND_LABELS[editor.kind]}
                                <MixGuideToggle open={editorGuideOpen} onToggle={() => setEditorGuideOpen((v) => !v)} />
                            </div>
                            {/* 上传替换：改现成的件时先问一声，表单里已经有内容了 */}
                            <button
                                type="button"
                                className="mix-icon-btn"
                                onClick={() => {
                                    if (!editor.initial) { editorFileRef.current?.click(); return; }
                                    setConfirm({
                                        title: "用文件替换表单内容？",
                                        body: <>会把「{editor.initial.name}」现在填的内容整份换成文件里的那一份（JSON 或 PNG 卡都行）。<br />换完还没保存，看一眼不对可以直接关掉不存。<br />已上架的关联不会丢，保存后点更新仍是覆盖同一条。</>,
                                        confirmText: "选择文件",
                                        run: () => editorFileRef.current?.click(),
                                    });
                                }}
                                aria-label="上传替换"
                                title="上传文件替换表单内容（JSON / PNG 卡）"
                            >
                                <Upload size={17} />
                            </button>
                            <button type="button" className="mix-icon-btn" onClick={() => setEditor(null)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body">
                            <MixMaterialEditor
                                key={`${editor.kind}-${editorSeq}`}
                                kind={editor.kind}
                                guideOpen={editorGuideOpen}
                                initial={editor.initial}
                                onSave={(material) => {
                                    // 编辑器不经手发布记账字段，保存时从原件带回来，别把云端关联弄丢；
                                    // updatedAt 会被重打，所以保存后自然进入"有未上架修改"态
                                    saveMixMaterial(editor.initial?.publishedId
                                        ? { ...material, publishedId: editor.initial.publishedId, publishedAt: editor.initial.publishedAt }
                                        : material);
                                    // 在文件夹里新建的就放在这个文件夹
                                    if (!editor.initial && openFolder?.scope === material.kind) moveToMixFolder([material.id], openFolder.id);
                                    // 机括改完，正在跑的沙盒里还是老代码——收掉，下次调用重建
                                    if (material.kind === "mechanism") disposeMixSandboxesForMaterial(material.id);
                                    setEditor(null);
                                    refresh();
                                    showToast(`「${material.name}」已入柜。`);
                                }}
                                onCancel={() => setEditor(null)}
                            />
                        </div>
                    </div>
                </div>
            ) : null}

            {/* 吧台选材 */}
            {slotEditor ? (
                <MixSlotEditor
                    kind={slotEditor}
                    entries={mixSlotEntries(barSlots, slotEditor)}
                    resolve={(id) => getMixBuiltin(id) ?? cabinet.find((m) => m.id === id) ?? null}
                    varNames={barVarNames}
                    onChange={(next) => setBarSlots((prev) => {
                        const merged = { ...prev };
                        if (next.length) merged[slotEditor] = next;
                        else delete merged[slotEditor];
                        return merged;
                    })}
                    onPickMore={() => setSlotPicker(slotEditor)}
                    onClose={() => setSlotEditor(null)}
                />
            ) : null}

            {slotPicker ? (
                <div className="mix-sheet-mask" onClick={() => setSlotPicker(null)}>
                    <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="mix-sheet-head">
                            {pickerFolder ? <button type="button" className="mix-icon-btn mix-folder-back" onClick={() => setPickerFolderId(null)} aria-label="返回"><ChevronLeft size={20} /></button> : null}
                            <div className="mix-sheet-title">{pickerFolder ? pickerFolder.name : <>挑一件{MIX_KIND_LABELS[slotPicker]}</>}</div>
                            {slotPicker !== "character" && mixSlotEntries(barSlots, slotPicker).length ? (
                                <button
                                    type="button"
                                    className="mix-pill-btn"
                                    data-tone="ghost"
                                    onClick={() => {
                                        setBarSlots((prev) => {
                                            const next = { ...prev };
                                            delete next[slotPicker];
                                            return next;
                                        });
                                        setSlotPicker(null);
                                    }}
                                >
                                    不加这味
                                </button>
                            ) : null}
                            <button type="button" className="mix-icon-btn" onClick={() => setSlotPicker(null)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        {/* 进出文件夹都从头看 */}
                        <div className="mix-sheet-body" key={pickerFolderId ?? "root"}>
                            {pickerView.groups.length ? (
                                <div className="mix-mat-list mix-folder-list">
                                    {pickerView.groups.map(({ folder, items }) => <MixFolderRow folder={folder} names={items.map((m) => m.name)} onOpen={() => setPickerFolderId(folder.id)} key={folder.id} />)}
                                </div>
                            ) : null}
                            {pickerView.items.length === 0 ? (pickerView.groups.length ? null : (
                                <div className="mix-empty">
                                    <Archive size={30} strokeWidth={1.4} />
                                    酒柜里还没有{MIX_KIND_LABELS[slotPicker]}——
                                    <br />
                                    去酒柜页点 ＋ 自建一件。
                                </div>
                            )) : (
                                <div className={mixKindHasCover(slotPicker) ? "mix-waterfall" : "mix-mat-list"}>
                                    {pickerView.items.map((material) => (
                                        <MatCard
                                            kind={material.kind}
                                            name={material.name}
                                            hook={material.hook}
                                            tags={material.tags}
                                            cover={material.kind === "character" || material.kind === "persona" ? material.cover : undefined}
                                            preview={mixMatHasAutoCover(material) ? <MixMatAutoCover material={material} /> : undefined}
                                            badge={isMixBuiltinId(material.id) ? "官方" : undefined}
                                            onClick={() => {
                                                const add = () => {
                                                    setBarSlots((prev) => {
                                                        const current = mixSlotEntries(prev, slotPicker);
                                                        // 已经在这一格里就不重复加
                                                        if (current.some((e) => e.materialId === material.id)) return prev;
                                                        // 材料写了默认生效条件就带上，放进去以后在格子里照样能改
                                                        return { ...prev, [slotPicker]: [...current, mixEntryFor(material)] };
                                                    });
                                                    setSlotPicker(null);
                                                };
                                                // 信任模式的机括不进沙盒：装进配方前让人知道自己在装什么（与插件安装同一规矩）
                                                if (material.kind === "mechanism" && material.trusted) {
                                                    setConfirm({
                                                        title: "这件机括是信任模式",
                                                        body: <>「{material.name}」的代码<b>直接在对局页面里运行，不进沙盒</b>：它能画进正文、能自己联网，也能读写这台小手机上的数据。<br />只在你信任作者、清楚它做了什么时装入。</>,
                                                        confirmText: "我知道，装入",
                                                        run: add,
                                                    });
                                                    return;
                                                }
                                                add();
                                            }}
                                            key={material.id}
                                        />
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            ) : null}

            {/* 酒局备注：只改列表上这一行怎么显示，不动对局内容，也不把这一局顶到最上面 */}
            {noteEdit ? (
                <div className="mix-sheet-mask" onClick={() => setNoteEdit(null)}>
                    <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="mix-sheet-head">
                            <div className="mix-sheet-title">酒局备注</div>
                            <button type="button" className="mix-icon-btn" onClick={() => setNoteEdit(null)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body">
                            <input
                                className="mix-input"
                                value={noteEdit.draft}
                                onChange={(e) => setNoteEdit({ ...noteEdit, draft: e.target.value })}
                                placeholder={noteEdit.label}
                                maxLength={60}
                                autoFocus
                            />
                            <label className="mix-form-label">文件夹</label>
                            <MixFolderField value={noteEdit.folder} names={folderNamesOf(["game"])} onChange={(folder) => setNoteEdit({ ...noteEdit, folder })} />
                            <div className="mix-form-footer">
                                <button type="button" className="mix-ghost-btn" onClick={() => setNoteEdit(null)}>取消</button>
                                <button
                                    type="button"
                                    className="mix-brew-btn"
                                    onClick={() => {
                                        patchMixSessionMeta(noteEdit.id, { note: noteEdit.draft.trim() || undefined });
                                        fileMixItems([{ id: noteEdit.id, scope: "game" }], mixFolderChoiceName(noteEdit.folder));
                                        setNoteEdit(null);
                                        refresh();
                                    }}
                                >
                                    保存
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            ) : null}

            {/* 命名并保存特调 */}
            {nameSheetOpen ? (
                <div className="mix-sheet-mask" onClick={() => setNameSheetOpen(false)}>
                    <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="mix-sheet-head">
                            <div className="mix-sheet-title">给这杯特调命名</div>
                            <button type="button" className="mix-icon-btn" onClick={() => setNameSheetOpen(false)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body">
                            <input className="mix-input" value={recipeName} onChange={(e) => setRecipeName(e.target.value)} placeholder="特调名" />
                            <div className="mix-detail-label" style={{ margin: "12px 2px 6px" }}>这杯里有</div>
                            <div className="mix-detail-value">
                                {MIX_SLOT_ORDER.filter((k) => slotMaterials[k]?.length)
                                    .map((k) => `${MIX_KIND_LABELS[k]} · ${(slotMaterials[k] ?? []).map((m) => m.name).join(" + ")}${k === "persona" ? "（只这一局，不存进配方）" : ""}`)
                                    .join("\n")}
                            </div>
                            <div className="mix-form-footer">
                                <button type="button" className="mix-ghost-btn" onClick={() => setNameSheetOpen(false)}>再想想</button>
                                <button type="button" className="mix-brew-btn" onClick={handleSaveRecipe}>保存并开局</button>
                            </div>
                        </div>
                    </div>
                </div>
            ) : null}

            {/* 特调更多操作 */}
            {recipeMenu ? (
                <div className="mix-sheet-mask" onClick={() => setRecipeMenu(null)}>
                    <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="mix-sheet-head">
                            <div className="mix-sheet-title">{recipeMenu.name}</div>
                            <button type="button" className="mix-icon-btn" onClick={() => setRecipeMenu(null)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body">
                            <div className="mix-author-row mix-detail-author">
                                {recipeMenu.imported ? (
                                    <>
                                        <AuthorAvatar name={recipeMenu.author || "匿名调酒师"} avatar={recipeMenu.authorAvatar} />
                                        <span className="mix-author-name">@{recipeMenu.author || "匿名调酒师"}</span>
                                    </>
                                ) : (
                                    <>
                                        <AuthorAvatar name={profile.name || "我"} avatar={profile.avatar} />
                                        <span className="mix-author-name">{profile.name || "我"}</span>
                                        <span className="mix-mat-stats">发布时以创作者资料为准</span>
                                    </>
                                )}
                            </div>
                            <button
                                type="button"
                                className="mix-action-row"
                                onClick={() => {
                                    setRenaming({ recipe: recipeMenu, draft: recipeMenu.name });
                                    setRecipeMenu(null);
                                }}
                            >
                                <Pencil size={17} />
                                <span>重命名<i>只改这杯的名字，搭配不动</i></span>
                            </button>
                            <button
                                type="button"
                                className="mix-action-row"
                                onClick={() => {
                                    setBarSlots({ ...recipeMenu.slots });
                                    // 进"存回原杯"模式：调配时覆写这杯再开局（导入的配方材料内容动不了，但换用哪件随便）
                                    setBarEditing(recipeMenu);
                                    setBarTab("create");
                                    setRecipeMenu(null);
                                    showToast("已装回吧台，改完点调配会存回这杯。");
                                }}
                            >
                                <SlidersHorizontal size={17} />
                                <span>装载到吧台<i>{recipeMenu.imported ? "换用哪件材料可以改，调配时存回这杯" : "把这杯的材料放回槽位，改完调配时存回这杯"}</i></span>
                            </button>
                            <button
                                type="button"
                                className="mix-action-row"
                                onClick={() => {
                                    setMoving({ title: "移到文件夹", items: [{ id: recipeMenu.id, scope: "recipe" }] });
                                    setRecipeMenu(null);
                                }}
                            >
                                <FolderInput size={17} />
                                <span>移到文件夹</span>
                            </button>
                            {recipeMenu.imported ? null : (
                            <button
                                type="button"
                                className="mix-action-row"
                                onClick={() => {
                                    const target = recipeMenu;
                                    setRecipeMenu(null);
                                    void exportMixRecipeFile(target)
                                        .then(() => showToast("配方文件已导出：整杯打包，含引用的全部非官方材料。"))
                                        .catch((error) => showToast(error instanceof Error ? error.message : "导出失败"));
                                }}
                            >
                                <Download size={17} />
                                <span>导出文件<i>整杯打包成 JSON，可发资源市场或私下分享</i></span>
                            </button>
                            )}
                            {recipeMenu.imported ? null : (
                            <button
                                type="button"
                                className="mix-action-row"
                                onClick={() => {
                                    const { publishedId: _p, publishedAt: _a, imported: _i, ...rest } = recipeMenu;
                                    const now = Date.now();
                                    const dup: MixRecipe = { ...rest, id: createMixId("mixrec"), name: `${recipeMenu.name} 副本`, createdAt: now, updatedAt: now };
                                    saveMixRecipe(dup);
                                    if (places[recipeMenu.id]) moveToMixFolder([dup.id], places[recipeMenu.id]);
                                    setRecipeMenu(null);
                                    refresh();
                                    showToast(`已复制为「${dup.name}」，不关联云端。`);
                                }}
                            >
                                <Copy size={17} />
                                <span>复制配方<i>生成一杯不关联云端的新配方，基于它继续改</i></span>
                            </button>
                            )}
                            {recipeMenu.imported || !hallOn ? null : (
                            <button
                                type="button"
                                className="mix-action-row"
                                disabled={sharing}
                                onClick={() => {
                                    const target = recipeMenu;
                                    const plan = planShareRecipe(target);
                                    if (!plan.character) {
                                        showToast("这杯特调缺角色卡，没法分享。");
                                        return;
                                    }
                                    if (plan.blockers.length > 0) {
                                        showToast(`「${plan.blockers[0].name}」是旧版随配方导入的材料，云端没有条目，换成酒材页上的版本再分享。`);
                                        return;
                                    }
                                    setRecipeMenu(null);
                                    const syncNotes = (
                                        <>
                                            {plan.toPublish.length > 0 ? (
                                                <><br /><b>{plan.toPublish.length} 味材料会先上架到酒材页</b>（完整内容公开、可被单独入柜）：{plan.toPublish.map((m) => m.name).join("、")}。</>
                                            ) : null}
                                            {plan.toSync.length > 0 ? (
                                                <><br />{plan.toSync.length} 味已上架材料的本地修改会同步到云端：{plan.toSync.map((m) => m.name).join("、")}。</>
                                            ) : null}
                                        </>
                                    );
                                    setConfirm(target.publishedId ? {
                                        title: "更新配方页上的版本？",
                                        body: <>会把「{target.name}」在配方页上的搭配替换成现在这一份。<br />点赞、入柜数与评论都会保留。{syncNotes}</>,
                                        confirmText: "更新",
                                        run: () => void handleShareRecipe(target),
                                    } : {
                                        title: "分享到配方页？",
                                        body: <>「{target.name}」发布的是<b>搭配与引用</b>，材料内容以酒材页上各自的条目为准，别人可以一键连料入柜。{syncNotes}</>,
                                        confirmText: "分享",
                                        run: () => void handleShareRecipe(target),
                                    });
                                }}
                            >
                                {recipeMenu.publishedId ? <RefreshCw size={17} /> : <Share2 size={17} />}
                                <span>
                                    {recipeMenu.publishedId ? "更新配方页上的版本" : "分享到配方页"}
                                    <i>{recipeMenu.publishedId ? "用现在这一份替换掉配方页上的旧版，社交数据保留" : "连同材料一起发布，别人可以连料入柜"}</i>
                                </span>
                            </button>
                            )}
                            <button
                                type="button"
                                className="mix-action-row"
                                data-tone="danger"
                                onClick={() => {
                                    const target = recipeMenu;
                                    setRecipeMenu(null);
                                    setConfirm({
                                        title: "删除这杯特调？",
                                        body: <>只删「{target.name}」这个搭配，里面的材料还留在酒柜里。</>,
                                        confirmText: "删除",
                                        tone: "danger",
                                        run: () => {
                                            deleteMixRecipe(target.id);
                                            refresh();
                                            showToast("这杯特调已倒掉。");
                                        },
                                    });
                                }}
                            >
                                <Trash2 size={17} />
                                <span>删除这杯<i>材料还在酒柜里，只删配方本身</i></span>
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}

            {/* 配方重命名 */}
            {renaming ? (
                <div className="mix-sheet-mask" onClick={() => setRenaming(null)}>
                    <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="mix-sheet-head">
                            <div className="mix-sheet-title">重命名</div>
                            <button type="button" className="mix-icon-btn" onClick={() => setRenaming(null)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body">
                            <input
                                className="mix-input"
                                value={renaming.draft}
                                autoFocus
                                onChange={(e) => setRenaming({ ...renaming, draft: e.target.value })}
                                placeholder="特调名"
                            />
                            <div className="mix-form-footer">
                                <button type="button" className="mix-ghost-btn" onClick={() => setRenaming(null)}>取消</button>
                                <button
                                    type="button"
                                    className="mix-brew-btn"
                                    disabled={!renaming.draft.trim()}
                                    onClick={() => {
                                        const name = renaming.draft.trim();
                                        if (!name) return;
                                        const fresh = getMixRecipe(renaming.recipe.id) ?? renaming.recipe;
                                        saveMixRecipe({ ...fresh, name, updatedAt: Date.now() });
                                        // 这杯正装在吧台上改着：吧台那行提示跟着换名字
                                        if (barEditing?.id === fresh.id) setBarEditing({ ...barEditing, name });
                                        setRenaming(null);
                                        refresh();
                                        showToast(`已重命名为「${name}」。`);
                                    }}
                                >
                                    保存
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            ) : null}

            {/* 开场白选择 */}
            {openingPicker && openingCard?.kind === "character" ? (
                <div className="mix-sheet-mask" onClick={() => setOpeningPicker(null)}>
                    <div className="mix-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="mix-sheet-head">
                            <div className="mix-sheet-title">选一段开场</div>
                            <button type="button" className="mix-icon-btn" onClick={() => setOpeningPicker(null)} aria-label="关闭"><X size={18} /></button>
                        </div>
                        <div className="mix-sheet-body">
                            {/* 只列非空的几段：序号和装配器取开场时数的是同一份 */}
                            {(openingCard as MixCharacterCard).openings.map((o) => o.trim()).filter(Boolean).map((opening, i) => (
                                <button type="button" className="mix-opening-option" key={i} onClick={() => startWithOpening(openingPicker, i)}>
                                    {opening.length > 120 ? `${opening.slice(0, 120)}…` : opening}
                                </button>
                            ))}
                            {/* 卡上的开场后面接内置两项：定制开场白（让 AI 按两边人设现写）、不要开场白 */}
                            <button type="button" className="mix-opening-option" data-builtin="generate" onClick={() => startWithOpening(openingPicker, MIX_OPENING_GENERATE)}>
                                <Sparkles size={15} />
                                <span>定制开场白</span>
                            </button>
                            <button type="button" className="mix-opening-option" data-builtin="blank" onClick={() => startWithOpening(openingPicker, MIX_OPENING_NONE)}>
                                <MessageSquareDashed size={15} />
                                <span>不要开场白</span>
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}

            <input
                ref={importFileRef}
                type="file"
                accept="application/json,.json,image/png,.png"
                style={{ display: "none" }}
                onChange={(e) => { void handleImportFile(e.target.files?.[0]); e.target.value = ""; }}
            />

            {/* 编辑器里的上传替换用的是另一个 input：它不入柜，只替表单 */}
            <input
                ref={editorFileRef}
                type="file"
                accept="application/json,.json,image/png,.png"
                style={{ display: "none" }}
                onChange={(e) => { void handleEditorReplace(e.target.files?.[0]); e.target.value = ""; }}
            />

            {confirm ? (
                <MixConfirm
                    title={confirm.title}
                    body={confirm.body}
                    confirmText={confirm.confirmText}
                    tone={confirm.tone}
                    onConfirm={() => { const run = confirm.run; setConfirm(null); run(); }}
                    onCancel={() => setConfirm(null)}
                />
            ) : null}

            {toast ? <div className="mix-toast">{toast}</div> : null}
        </div>
    );
}
