"use client";

import { useState, useEffect, useContext, type CSSProperties } from "react";
import {
    Asterisk,
    BookOpen,
    Box,
    Brain,
    Check,
    ChevronRight,
    Code2,
    Languages,
    Layers,
    Martini,
    Mic,
    Music,
    RotateCcw,
    User,
    UserPlus,
    Wrench,
    X,
    type LucideIcon,
} from "lucide-react";
import { SettingsContext } from "../phone-settings-app";
import { ICONS, type IconId } from "@/lib/desktop-config";
import { IconGlyph } from "@/components/icon-glyph";
import { CUSTOM_APPS_UPDATED_EVENT, loadInstalledCustomApps } from "@/lib/custom-app-storage";
import { toCustomAppIconId } from "@/lib/custom-app-types";
import type { InstalledCustomApp } from "@/lib/custom-app-types";

/** Map ContentAppId → IconId (only needed where they differ) */
const APP_ICON_MAP: Partial<Record<ContentAppId, IconId>> = {
    adventure: "mapmode",
    vn: "vnmode",
};
const appIconId = (appId: ContentAppId): IconId => APP_ICON_MAP[appId] ?? appId as IconId;
import type {
    BindingConfig,
    BindingSlot,
    CharacterBinding,
    ContentAppId,
    ApiConfig,
    VoiceApiConfig,
    PresetConfig,
    WorldBookConfig,
    RegexConfig,
} from "@/lib/settings-types";
import { CONTENT_APP_IDS, CONTENT_APP_LABELS } from "@/lib/settings-types";
import { BINDING_ACCENTS, CONTENT_APP_ACCENTS } from "@/lib/ui-accent-colors";
import {
    loadBindingConfig,
    saveBindingConfig,
    getCharacterBinding,
    setCharacterBinding,
    loadApiConfigs,
    loadVoiceConfigs,
    loadPresets,
    loadWorldBooks,
    loadRegexes,
    loadUserIdentities,
    ensureSettingsStorageHydrated,
} from "@/lib/settings-storage";
import { hydrateKvDb } from "@/lib/kv-db";
import { loadWorldBookFolders, loadWorldBookRootOrder, type WorldBookFolder } from "@/lib/worldbook-folders";
import { loadApiConfigFolders, loadApiConfigRootOrder, type ApiConfigFolder } from "@/lib/api-config-folders";
import { loadUserIdentityFolders, type UserIdentityFolder } from "@/lib/user-identity-folders";
import { MUSIC_API_DESC, MUSIC_API_INHERIT_LABEL, MUSIC_API_LABEL, withMusicAppApiId } from "@/lib/app-api-binding";
import { BindingSheetFolderOptions } from "./folder-picker-options";
import type { UserIdentity } from "@/components/settings/user-identity";
import { userIdentityLabelParts } from "@/lib/user-identity-label";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";

type Level = "global" | "character" | "app";
type SingleBindingField = "apiConfigId" | "voiceConfigId" | "presetId" | "userIdentityId";
type MultiBindingField = "worldBookIds" | "regexIds";
type BindingField = SingleBindingField | MultiBindingField;
/** musicAppApi 不是 BindingConfig 的字段：它是 appDefaults.music.apiConfigId，见 lib/app-api-binding */
type AuxBindingField = "memorySummaryApiConfigId" | "embeddingApiConfigId" | "mascotApiConfigId" | "reasoningTranslateApiConfigId" | "qaApiConfigId" | "mixologyApiConfigId" | "musicAppApi";

const BINDING_FIELD_VISUALS: Record<BindingField, { icon: LucideIcon; color: string }> = {
    apiConfigId: { icon: Code2, color: BINDING_ACCENTS.api },
    voiceConfigId: { icon: Mic, color: BINDING_ACCENTS.voice },
    presetId: { icon: Layers, color: BINDING_ACCENTS.preset },
    worldBookIds: { icon: BookOpen, color: BINDING_ACCENTS.worldBook },
    regexIds: { icon: Asterisk, color: BINDING_ACCENTS.regex },
    userIdentityId: { icon: User, color: BINDING_ACCENTS.identity },
};

const AUX_FIELD_VISUALS: Record<AuxBindingField, { icon: LucideIcon; color: string }> = {
    memorySummaryApiConfigId: { icon: Brain, color: BINDING_ACCENTS.memory },
    embeddingApiConfigId: { icon: Box, color: BINDING_ACCENTS.embedding },
    mascotApiConfigId: { icon: Code2, color: BINDING_ACCENTS.api },
    reasoningTranslateApiConfigId: { icon: Languages, color: BINDING_ACCENTS.voice },
    qaApiConfigId: { icon: Wrench, color: BINDING_ACCENTS.api },
    mixologyApiConfigId: { icon: Martini, color: BINDING_ACCENTS.preset },
    musicAppApi: { icon: Music, color: CONTENT_APP_ACCENTS.music },
};

const APP_OVERRIDE_COLORS = CONTENT_APP_ACCENTS;
const REGEX_BINDABLE_APP_IDS: ContentAppId[] = ["chat", "group_chat", "story"];

const bindingAccentStyle = (color: string): CSSProperties => ({
    "--binding-accent": color,
} as CSSProperties);

const CUSTOM_APP_BINDING_PREFIX = "custom_app:";

const isCustomAppBindingId = (appId: string | null | undefined): boolean => (
    Boolean(appId?.startsWith(CUSTOM_APP_BINDING_PREFIX))
);

const canBindRegexInApp = (appId: string | null | undefined): boolean => (
    Boolean(appId && (REGEX_BINDABLE_APP_IDS.includes(appId as ContentAppId) || isCustomAppBindingId(appId)))
);

export function BindingManager() {
    const { setSubpageTitle, setOverrideBack } = useContext(SettingsContext);

    const [config, setConfig] = useState<BindingConfig>({ globalDefaults: {}, characterBindings: [] });
    const [characters, setCharacters] = useState<Character[]>([]);
    const [apiConfigs, setApiConfigs] = useState<ApiConfig[]>([]);
    const [voiceConfigs, setVoiceConfigs] = useState<VoiceApiConfig[]>([]);
    const [presets, setPresets] = useState<PresetConfig[]>([]);
    const [worldBooks, setWorldBooks] = useState<WorldBookConfig[]>([]);
    const [worldBookFolders, setWorldBookFolders] = useState<WorldBookFolder[]>([]);
    const [apiConfigFolders, setApiConfigFolders] = useState<ApiConfigFolder[]>([]);
    const [identityFolders, setIdentityFolders] = useState<UserIdentityFolder[]>([]);
    // 选 API / 世界书时点进了哪个文件夹（null = 最外层）
    const [pickerFolderId, setPickerFolderId] = useState<string | null>(null);
    const [regexes, setRegexes] = useState<RegexConfig[]>([]);
    const [identities, setIdentities] = useState<UserIdentity[]>([]);
    const [customApps, setCustomApps] = useState<InstalledCustomApp[]>([]);

    const [level, setLevel] = useState<Level>("global");
    const [selectedCharId, setSelectedCharId] = useState<string>("");
    const [selectedAppId, setSelectedAppId] = useState<string | null>(null);
    const [activeGlobalSheetField, setActiveGlobalSheetField] = useState<BindingField | null>(null);
    const [activeSlotSheetField, setActiveSlotSheetField] = useState<BindingField | null>(null);
    const [activeAuxSheetField, setActiveAuxSheetField] = useState<AuxBindingField | null>(null);
    const [showCharacterPicker, setShowCharacterPicker] = useState(false);
    const [isLoaded, setIsLoaded] = useState(false);

    const reloadData = () => {
        setApiConfigs(loadApiConfigs());
        setApiConfigFolders(loadApiConfigFolders());
        setVoiceConfigs(loadVoiceConfigs());
        setPresets(loadPresets());
        setWorldBooks(loadWorldBooks());
        setWorldBookFolders(loadWorldBookFolders());
        setRegexes(loadRegexes());
        setIdentities(loadUserIdentities());
        setIdentityFolders(loadUserIdentityFolders());
    };

    useEffect(() => {
        setPickerFolderId(null);
    }, [activeGlobalSheetField, activeSlotSheetField, activeAuxSheetField]);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            await Promise.all([hydrateKvDb(), ensureSettingsStorageHydrated()]);
            if (cancelled) return;
            setConfig(loadBindingConfig());
            setCharacters(loadCharacters());
            setCustomApps(loadInstalledCustomApps());
            reloadData();
            setIsLoaded(true);
        })();
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        const handler = () => setCustomApps(loadInstalledCustomApps());
        window.addEventListener(CUSTOM_APPS_UPDATED_EVENT, handler);
        return () => window.removeEventListener(CUSTOM_APPS_UPDATED_EVENT, handler);
    }, []);

    const getCustomAppByBindingId = (appId: string | null | undefined): InstalledCustomApp | null => {
        if (!appId?.startsWith(CUSTOM_APP_BINDING_PREFIX)) return null;
        const customAppId = appId.slice(CUSTOM_APP_BINDING_PREFIX.length);
        return customApps.find(app => app.id === customAppId) ?? null;
    };

    const getAppLabel = (appId: string): string => {
        const customApp = getCustomAppByBindingId(appId);
        if (customApp) return customApp.name;
        return CONTENT_APP_LABELS[appId as ContentAppId] ?? appId;
    };

    // Auto-clean stale binding IDs when resource lists change
    useEffect(() => {
        if (!isLoaded) return;
        const validSets = {
            api: new Set(apiConfigs.map(c => c.id)),
            voice: new Set(voiceConfigs.map(c => c.id)),
            preset: new Set(presets.map(p => p.id)),
            identity: new Set(identities.map(i => i.id)),
            wb: new Set(worldBooks.map(w => w.id)),
            regex: new Set(regexes.map(r => r.id)),
        };
        const cleanSlot = (slot: BindingSlot): [BindingSlot, boolean] => {
            const s = { ...slot };
            let changed = false;
            if (s.apiConfigId && !validSets.api.has(s.apiConfigId)) { s.apiConfigId = undefined; changed = true; }
            if (s.voiceConfigId && !validSets.voice.has(s.voiceConfigId)) { s.voiceConfigId = undefined; changed = true; }
            if (s.presetId && !validSets.preset.has(s.presetId)) { s.presetId = undefined; changed = true; }
            if (s.userIdentityIds) {
                // 多选的身份：删掉的面具拿掉，第一个跟 userIdentityId 对齐，只剩一个就不存这一组
                const f = s.userIdentityIds.filter(id => validSets.identity.has(id));
                if (f.length !== s.userIdentityIds.length || f[0] !== s.userIdentityId) changed = true;
                s.userIdentityIds = f.length > 1 ? f : undefined;
                if (f.length > 0) s.userIdentityId = f[0];
            }
            if (s.userIdentityId && !validSets.identity.has(s.userIdentityId)) { s.userIdentityId = undefined; changed = true; }
            if (s.worldBookIds) {
                const f = s.worldBookIds.filter(id => validSets.wb.has(id));
                if (f.length !== s.worldBookIds.length) changed = true;
                s.worldBookIds = f.length > 0 ? f : undefined;
            }
            if (s.regexIds) {
                const f = s.regexIds.filter(id => validSets.regex.has(id));
                if (f.length !== s.regexIds.length) changed = true;
                s.regexIds = f.length > 0 ? f : undefined;
            }
            return [s, changed];
        };
        setConfig(prev => {
            let dirty = false;
            const [gd, gChanged] = cleanSlot(prev.globalDefaults);
            if (gChanged) dirty = true;
            // 全局三项「所见即所得」：不允许未设置，缺省/悬空清理后落位为实际兜底值
            // （API=第一个配置、预设=内置、身份=第一条），界面显示的就是实际生效的
            if (apiConfigs.length > 0 && !gd.apiConfigId) { gd.apiConfigId = apiConfigs[0].id; dirty = true; }
            if (presets.length > 0 && !gd.presetId) { gd.presetId = (presets.find(p => p.builtIn) ?? presets[0]).id; dirty = true; }
            if (identities.length > 0 && !gd.userIdentityId) { gd.userIdentityId = identities[0].id; dirty = true; }
            const newAppDefaults: Record<string, BindingSlot> = {};
            for (const [appId, slot] of Object.entries(prev.appDefaults ?? {})) {
                if (!slot) continue;
                const [cleaned, aChanged] = cleanSlot(slot);
                if (aChanged) dirty = true;
                newAppDefaults[appId] = cleaned;
            }
            const newBindings = prev.characterBindings.map(b => {
                const [defaults, dChanged] = cleanSlot(b.defaults);
                if (dChanged) dirty = true;
                const newOverrides: Record<string, BindingSlot> = {};
                for (const [k, v] of Object.entries(b.appOverrides)) {
                    if (!v) continue;
                    const [cleaned, oChanged] = cleanSlot(v);
                    if (oChanged) dirty = true;
                    newOverrides[k] = cleaned;
                }
                return { ...b, defaults, appOverrides: newOverrides };
            });
            const next: BindingConfig = { ...prev, globalDefaults: gd, appDefaults: newAppDefaults, characterBindings: newBindings };
            if (prev.memorySummaryApiConfigId && !validSets.api.has(prev.memorySummaryApiConfigId)) {
                next.memorySummaryApiConfigId = undefined;
                dirty = true;
            }
            if (prev.embeddingApiConfigId && !validSets.api.has(prev.embeddingApiConfigId)) {
                next.embeddingApiConfigId = undefined;
                dirty = true;
            }
            if (prev.mascotApiConfigId && !validSets.api.has(prev.mascotApiConfigId)) {
                next.mascotApiConfigId = undefined;
                dirty = true;
            }
            if (prev.qaApiConfigId && !validSets.api.has(prev.qaApiConfigId)) {
                next.qaApiConfigId = undefined;
                dirty = true;
            }
            if (prev.mixologyApiConfigId && !validSets.api.has(prev.mixologyApiConfigId)) {
                next.mixologyApiConfigId = undefined;
                dirty = true;
            }
            if (dirty) {
                saveBindingConfig(next);
                return next;
            }
            return prev;
        });
    }, [isLoaded, apiConfigs, voiceConfigs, presets, worldBooks, regexes, identities]);

    // Navigation management
    useEffect(() => {
        if (level === "global") {
            setOverrideBack(null);
            setSubpageTitle(null);
        } else if (level === "character") {
            const charName = characters.find(c => c.id === selectedCharId)?.name || "角色";
            setSubpageTitle(`${charName} 的绑定`);
            setOverrideBack(() => () => {
                setLevel("global");
                setSelectedCharId("");
            });
        } else if (level === "app") {
            const charName = characters.find(c => c.id === selectedCharId)?.name || "角色";
            const appLabel = selectedAppId ? getAppLabel(selectedAppId) : "";
            setSubpageTitle(`${appLabel} · ${charName}`);
            setOverrideBack(() => () => {
                setLevel("character");
                setSelectedAppId(null);
            });
        }
    }, [level, selectedCharId, selectedAppId, characters, customApps, setSubpageTitle, setOverrideBack]);

    const persist = (newConfig: BindingConfig) => {
        setConfig(newConfig);
        saveBindingConfig(newConfig);
    };

    const updateGlobalSlot = (field: keyof BindingSlot, value: string | string[] | undefined) => {
        const newGlobal = { ...config.globalDefaults, [field]: value || undefined };
        persist({ ...config, globalDefaults: newGlobal });
    };

    const updateCharDefaultSlot = (field: keyof BindingSlot, value: string | string[] | undefined) => {
        const binding = getCharacterBinding(config, selectedCharId);
        const newDefaults = { ...binding.defaults, [field]: value || undefined };
        const newBinding: CharacterBinding = { ...binding, defaults: newDefaults };
        persist(setCharacterBinding(config, newBinding));
    };

    const updateAppSlot = (field: keyof BindingSlot, value: string | string[] | undefined) => {
        if (!selectedAppId) return;
        const binding = getCharacterBinding(config, selectedCharId);
        const appSlot = binding.appOverrides[selectedAppId] || {};
        const newAppSlot = { ...appSlot, [field]: value || undefined };
        const newOverrides = { ...binding.appOverrides, [selectedAppId]: newAppSlot };
        const newBinding: CharacterBinding = { ...binding, appOverrides: newOverrides };
        persist(setCharacterBinding(config, newBinding));
    };

    /** 一次改好几项（身份多选要同时写 userIdentityId 和 userIdentityIds） */
    const handleUpdatePatch = (patch: Partial<BindingSlot>) => {
        if (level === "global") {
            persist({ ...config, globalDefaults: { ...config.globalDefaults, ...patch } });
            return;
        }
        const binding = getCharacterBinding(config, selectedCharId);
        if (level === "character") {
            persist(setCharacterBinding(config, { ...binding, defaults: { ...binding.defaults, ...patch } }));
        } else if (level === "app" && selectedAppId) {
            const appSlot = binding.appOverrides[selectedAppId] || {};
            const newOverrides = { ...binding.appOverrides, [selectedAppId]: { ...appSlot, ...patch } };
            persist(setCharacterBinding(config, { ...binding, appOverrides: newOverrides }));
        }
    };

    const resetAppBinding = () => {
        if (!selectedAppId) return;
        const binding = getCharacterBinding(config, selectedCharId);
        const newOverrides = { ...binding.appOverrides };
        delete newOverrides[selectedAppId];
        const newBinding: CharacterBinding = { ...binding, appOverrides: newOverrides };
        persist(setCharacterBinding(config, newBinding));
    };

    const getCurrentSlot = (): BindingSlot => {
        if (level === "global") return config.globalDefaults;
        const binding = getCharacterBinding(config, selectedCharId);
        if (level === "character") return binding.defaults;
        if (level === "app" && selectedAppId) return binding.appOverrides[selectedAppId] || {};
        return {};
    };

    const mergeSlotInto = (target: BindingSlot, slot?: BindingSlot): BindingSlot => {
        if (!slot) return target;
        if (slot.apiConfigId) target.apiConfigId = slot.apiConfigId;
        if (slot.voiceConfigId) target.voiceConfigId = slot.voiceConfigId;
        if (slot.presetId) target.presetId = slot.presetId;
        if (slot.userIdentityId) {
            target.userIdentityId = slot.userIdentityId;
            target.userIdentityIds = slot.userIdentityIds && slot.userIdentityIds.length > 1 ? [...slot.userIdentityIds] : undefined;
        }
        if (slot.worldBookIds && slot.worldBookIds.length > 0) target.worldBookIds = [...slot.worldBookIds];
        if (slot.regexIds && slot.regexIds.length > 0) target.regexIds = [...slot.regexIds];
        return target;
    };

    const getInheritedSlot = (): BindingSlot => {
        if (level === "global") return {};
        const inherited = mergeSlotInto({}, config.globalDefaults);
        const binding = getCharacterBinding(config, selectedCharId);
        if (level === "character") return inherited;
        mergeSlotInto(inherited, binding.defaults);
        if (level === "app" && selectedAppId) {
            mergeSlotInto(inherited, config.appDefaults?.[selectedAppId]);
            // 音乐没选「音乐 API」时跟的是这个角色聊天用的 API
            if (selectedAppId === "music" && !config.appDefaults?.music?.apiConfigId) {
                const chatApiId = binding.appOverrides.chat?.apiConfigId || config.appDefaults?.chat?.apiConfigId;
                if (chatApiId) inherited.apiConfigId = chatApiId;
            }
        }
        return inherited;
    };

    const getAppSpecificSlot = (appId: string): BindingSlot => {
        const binding = getCharacterBinding(config, selectedCharId);
        // 音乐 API 那一格是所有角色共用的，不算这个角色自己绑的，角标不数它
        const slot = mergeSlotInto({}, isCustomAppBindingId(appId) ? config.appDefaults?.[appId] : undefined);
        return mergeSlotInto(slot, binding.appOverrides[appId]);
    };

    const getInheritLabel = (): string => {
        if (level === "character") return "继承全局";
        if (level === "app") return "继承上级绑定";
        return "";
    };

    const handleUpdate = (field: keyof BindingSlot, value: string | string[] | undefined) => {
        if (level === "global") updateGlobalSlot(field, value);
        else if (level === "character") updateCharDefaultSlot(field, value);
        else if (level === "app") updateAppSlot(field, value);
    };

    // Count how many fields are overridden in an app slot
    const countOverrides = (slot?: BindingSlot, appId?: string): number => {
        if (!slot) return 0;
        let count = 0;
        if (slot.apiConfigId) count++;
        if (slot.voiceConfigId) count++;
        if (slot.presetId) count++;
        if (slot.userIdentityId) count++;
        if (slot.worldBookIds && slot.worldBookIds.length > 0) count++;
        if ((!appId || canBindRegexInApp(appId)) && slot.regexIds && slot.regexIds.length > 0) count++;
        return count;
    };

    const hasCharacterBinding = (characterId: string): boolean => {
        const binding = config.characterBindings.find(b => b.characterId === characterId);
        if (!binding) return false;
        return Boolean(
            binding.defaults.apiConfigId ||
            binding.defaults.voiceConfigId ||
            binding.defaults.presetId ||
            binding.defaults.userIdentityId ||
            (binding.defaults.worldBookIds && binding.defaults.worldBookIds.length > 0) ||
            (binding.defaults.regexIds && binding.defaults.regexIds.length > 0) ||
            Object.keys(binding.appOverrides).length > 0
        );
    };

    const openCharacterBinding = (characterId: string) => {
        setSelectedCharId(characterId);
        setSelectedAppId(null);
        setActiveSlotSheetField(null);
        setActiveAuxSheetField(null);
        setShowCharacterPicker(false);
        setLevel("character");
    };

    if (!isLoaded) return null;

    const currentSlot = getCurrentSlot();
    const inheritedSlot = getInheritedSlot();
    const inheritLabel = getInheritLabel();
    const appOverrideEntries = [
        ...CONTENT_APP_IDS
            .filter(appId => appIconId(appId) in ICONS)
            .map(appId => ({
                id: appId as string,
                label: CONTENT_APP_LABELS[appId],
                iconId: appIconId(appId),
                iconDataUrl: null as string | null,
                color: APP_OVERRIDE_COLORS[appId],
            })),
        ...customApps.map(app => ({
            id: toCustomAppIconId(app.id) as string,
            label: app.name,
            iconId: "appmarket" as IconId,
            iconDataUrl: app.iconDataUrl ?? null,
            color: "#14b8a6",
        })),
    ];

    const isMultiBindingField = (field: BindingField): field is MultiBindingField =>
        field === "worldBookIds" || field === "regexIds";

    const getBindingFieldLabel = (field: BindingField): string => {
        switch (field) {
            case "apiConfigId": return "API 配置";
            case "voiceConfigId": return "语音 API";
            case "presetId": return "预设";
            case "userIdentityId": return "用户身份";
            case "worldBookIds": return "世界书";
            case "regexIds": return "正则规则";
        }
    };

    const getBindingFieldDescription = (field: BindingField): string => {
        switch (field) {
            case "apiConfigId": return "全局文本生成接口";
            case "voiceConfigId": return "全局语音合成接口";
            case "presetId": return "全局提示词预设";
            case "userIdentityId": return "全局用户身份";
            case "worldBookIds": return "全局启用的世界书";
            case "regexIds": return "全局启用的正则规则";
        }
    };

    const getAuxFieldDescription = (field: AuxBindingField): string => {
        switch (field) {
            case "memorySummaryApiConfigId": return "用于聊天记忆压缩";
            case "embeddingApiConfigId": return "用于语义向量召回";
            case "mascotApiConfigId": return "用于小卷对话与工具调用";
            case "reasoningTranslateApiConfigId": return "用于翻译思考过程（思维链）内容";
            case "qaApiConfigId": return "用于工坊答疑、诊断与内容开发";
            case "mixologyApiConfigId": return "用于独家特调对局";
            case "musicAppApi": return MUSIC_API_DESC;
        }
    };

    const getAuxFieldLabel = (field: AuxBindingField): string => {
        switch (field) {
            case "memorySummaryApiConfigId": return "记忆总结 API";
            case "embeddingApiConfigId": return "向量召回 API";
            case "mascotApiConfigId": return "小卷助手 API";
            case "reasoningTranslateApiConfigId": return "思维链翻译 API";
            case "qaApiConfigId": return "工坊 API";
            case "mixologyApiConfigId": return "独家特调 API";
            case "musicAppApi": return MUSIC_API_LABEL;
        }
    };

    /** hint：名字后面浅灰色括号里的那部分（同名人设靠它分） */
    const getBindingFieldOptions = (field: BindingField): { id: string; name: string; hint?: string | null }[] => {
        switch (field) {
            case "apiConfigId":
                return apiConfigs.map(c => ({ id: c.id, name: c.name || c.provider }));
            case "voiceConfigId":
                return voiceConfigs.map(c => ({ id: c.id, name: c.name || c.provider }));
            case "presetId":
                return presets.map(p => ({ id: p.id, name: p.name }));
            case "userIdentityId":
                // 同名的面具带上备注（没备注就带职业/简介）才分得清
                return identities.map(i => ({ id: i.id, ...userIdentityLabelParts(i, identities) }));
            case "worldBookIds":
                return worldBooks.map(w => ({ id: w.id, name: w.name }));
            case "regexIds":
                return regexes.map(r => ({ id: r.id, name: r.name }));
        }
    };

    /** 这一层绑的身份（按顺序）；没多选时就是那一个 */
    const slotIdentityIds = (slot: BindingSlot): string[] => (
        slot.userIdentityIds && slot.userIdentityIds.length > 1
            ? slot.userIdentityIds
            : slot.userIdentityId ? [slot.userIdentityId] : []
    );

    const getSlotFieldValueDisplay = (slot: BindingSlot, field: BindingField): { text: string; isEmpty: boolean } => {
        const options = getBindingFieldOptions(field);
        if (field === "userIdentityId") {
            const ids = slotIdentityIds(slot).filter(id => options.some(item => item.id === id));
            if (ids.length > 1) {
                return { text: ids.map(id => options.find(item => item.id === id)?.name || "").join("、"), isEmpty: false };
            }
        }
        if (isMultiBindingField(field)) {
            const selectedIds = (slot[field] || []).filter(id => options.some(item => item.id === id));
            if (selectedIds.length === 0) return { text: "", isEmpty: true };
            if (selectedIds.length === 1) {
                return { text: options.find(item => item.id === selectedIds[0])?.name || "1 项已选", isEmpty: false };
            }
            return { text: `${selectedIds.length} 项已选`, isEmpty: false };
        }
        const value = slot[field];
        const selected = options.find(item => item.id === value);
        if (!selected) return { text: "", isEmpty: true };
        return { text: selected.hint ? `${selected.name}（${selected.hint}）` : selected.name, isEmpty: false };
    };

    const getInheritedFieldLabel = (field: BindingField, fallback: string): string => {
        const inherited = getSlotFieldValueDisplay(inheritedSlot, field);
        return inherited.isEmpty ? fallback : `继承：${inherited.text}`;
    };

    const getSlotFieldDisplay = (slot: BindingSlot, field: BindingField, emptyText: string): { text: string; isEmpty: boolean; isInherited: boolean } => {
        const current = getSlotFieldValueDisplay(slot, field);
        if (!current.isEmpty) return { ...current, isInherited: false };
        const inherited = getSlotFieldValueDisplay(inheritedSlot, field);
        if (!inherited.isEmpty) return { text: `继承：${inherited.text}`, isEmpty: false, isInherited: true };
        return { text: emptyText, isEmpty: true, isInherited: false };
    };

    const renderBindingFieldIcon = (field: BindingField, size = 23) => {
        const visual = BINDING_FIELD_VISUALS[field];
        const Icon = visual.icon;
        return (
            <span className="binding-choice-icon" style={bindingAccentStyle(visual.color)}>
                <Icon size={size} strokeWidth={1.9} />
            </span>
        );
    };

    const renderAuxFieldIcon = (field: AuxBindingField) => {
        const visual = AUX_FIELD_VISUALS[field];
        const Icon = visual.icon;
        return (
            <span className="binding-choice-icon binding-choice-icon-inline" style={bindingAccentStyle(visual.color)}>
                <Icon size={22} strokeWidth={1.8} />
            </span>
        );
    };

    const getAuxValue = (field: AuxBindingField): string | undefined => (
        field === "musicAppApi" ? config.appDefaults?.music?.apiConfigId : config[field]
    );

    const getAuxInheritLabel = (field: AuxBindingField): string => (
        field === "musicAppApi" ? MUSIC_API_INHERIT_LABEL : "继承全局"
    );

    const updateAuxField = (field: AuxBindingField, value: string | undefined) => {
        if (field === "musicAppApi") {
            persist(withMusicAppApiId(config, value));
            return;
        }
        persist({ ...config, [field]: value || undefined });
    };

    const renderAuxSelect = (
        field: AuxBindingField,
        label: string,
    ) => {
        const currentValue = getAuxValue(field);
        const options = apiConfigs.map(c => ({ id: c.id, name: c.name || c.provider }));
        const selectedOption = options.find(o => o.id === currentValue);
        const displayValue = selectedOption ? selectedOption.name : getAuxInheritLabel(field);

        return (
            <div key={field} className="binding-aux-select">
                <button
                    type="button"
                    onClick={() => {
                        reloadData();
                        setActiveAuxSheetField(field);
                    }}
                    className="binding-aux-trigger"
                    aria-haspopup="dialog"
                >
                    {renderAuxFieldIcon(field)}
                    <span className="binding-card-copy">
                        <span className="binding-choice-label">{label}</span>
                        <span className="binding-choice-desc">{getAuxFieldDescription(field)}</span>
                    </span>
                    <span className="binding-choice-row">
                        <span className={selectedOption ? "binding-choice-value" : "binding-choice-value is-empty"}>{displayValue}</span>
                        <ChevronRight
                            size={15}
                            strokeWidth={1.7}
                            className="binding-choice-chevron"
                        />
                    </span>
                </button>
            </div>
        );
    };

    const renderBindingSlotCards = (
        slot: BindingSlot,
        emptyText: string,
        onOpenField: (field: BindingField) => void,
        options?: { includeRegex?: boolean },
    ) => {
        const primaryFields: BindingField[] = ["apiConfigId", "voiceConfigId"];
        const compactFields: BindingField[] = options?.includeRegex === false
            ? ["presetId", "worldBookIds"]
            : ["presetId", "worldBookIds", "regexIds"];
        const renderBindingCard = (field: BindingField, variant: "large" | "small" | "wide") => {
            const display = getSlotFieldDisplay(slot, field, emptyText);
            const valueClassName = [
                "binding-choice-value",
                display.isEmpty ? "is-empty" : "",
                display.isInherited ? "is-inherited" : "",
            ].filter(Boolean).join(" ");
            return (
                <button
                    key={field}
                    type="button"
                    className={`binding-choice-card binding-choice-card-global binding-choice-card-${variant}`}
                    onClick={() => {
                        reloadData();
                        onOpenField(field);
                    }}
                >
                    <span className="binding-card-main">
                        {renderBindingFieldIcon(field, variant === "wide" ? 23 : 20)}
                        <span className="binding-card-copy">
                            <span className="binding-choice-label">{getBindingFieldLabel(field)}</span>
                            <span className="binding-choice-desc">{getBindingFieldDescription(field)}</span>
                        </span>
                    </span>
                    <span className="binding-choice-row">
                        <span className={valueClassName}>{display.text}</span>
                        <ChevronRight size={15} strokeWidth={1.7} className="binding-choice-chevron" />
                    </span>
                </button>
            );
        };

        return (
            <div className="binding-global-grid">
                <div className="binding-global-primary-row">
                    {primaryFields.map(field => renderBindingCard(field, "large"))}
                </div>
                <div className="binding-global-compact-row" data-count={compactFields.length}>
                    {compactFields.map(field => renderBindingCard(field, "small"))}
                </div>
                {renderBindingCard("userIdentityId", "wide")}
            </div>
        );
    };

    const renderGlobalSlotCards = () => (
        renderBindingSlotCards(config.globalDefaults, "未设置", setActiveGlobalSheetField)
    );

    const renderCharacterSlotCards = () => (
        renderBindingSlotCards(currentSlot, inheritLabel, setActiveSlotSheetField)
    );

    // 全局层不允许"未设置"的三项（API/预设/身份）：留空只会触发静默兜底，
    // 直接把兜底值落进存储并去掉未设置选项，所见即所得
    const isRequiredGlobalField = (field: BindingField): boolean =>
        field === "apiConfigId" || field === "presetId" || field === "userIdentityId";

    /** API 和世界书有文件夹时分层显示：最外层是置顶的、文件夹和没进文件夹的，点文件夹进去选里面的。
     *  多选（世界书）勾选是整体的一份，不同文件夹里的可以同时勾。别的字段照旧平铺。 */
    const folderPickerSource = (field: BindingField | "aux") => {
        if (field === "worldBookIds") {
            return {
                items: worldBooks.map(book => ({ id: book.id, name: book.name, folderId: book.folderId, pinned: book.pinned })),
                folders: worldBookFolders,
                rootOrder: loadWorldBookRootOrder(),
            };
        }
        if (field === "apiConfigId" || field === "aux") {
            return {
                items: apiConfigs.map(c => ({ id: c.id, name: c.name || c.provider, folderId: c.folderId, pinned: c.pinned })),
                folders: apiConfigFolders,
                rootOrder: loadApiConfigRootOrder(),
            };
        }
        // 用户身份：有身份进了文件夹才分层（和设置页一样文件夹在前），不然照旧平铺、备注用浅灰色
        if (field === "userIdentityId") {
            const known = new Set(identityFolders.map(folder => folder.id));
            if (!identities.some(i => i.folderId && known.has(i.folderId))) return null;
            return {
                items: identities.map(i => {
                    const { name, hint } = userIdentityLabelParts(i, identities);
                    return { id: i.id, name: hint ? `${name}（${hint}）` : name, folderId: i.folderId };
                }),
                folders: identityFolders,
                rootOrder: [],
            };
        }
        return null;
    };
    const renderFolderPickerOptions = (
        field: BindingField | "aux",
        isSelected: (id: string) => boolean,
        onPick: (id: string) => void,
        unsetRow: React.ReactNode,
        emptyRow: React.ReactNode,
    ) => {
        const source = folderPickerSource(field);
        if (!source) return null;
        return (
            <BindingSheetFolderOptions
                {...source}
                openFolderId={pickerFolderId}
                onOpenFolder={setPickerFolderId}
                isSelected={isSelected}
                onPick={onPick}
                unsetRow={unsetRow}
                emptyRow={emptyRow}
            />
        );
    };

    const renderGlobalPickerSheet = () => {
        if (!activeGlobalSheetField) return null;
        const field = activeGlobalSheetField;
        const label = getBindingFieldLabel(field);
        const options = getBindingFieldOptions(field);
        const isMulti = isMultiBindingField(field);
        const hideUnsetOption = isRequiredGlobalField(field);
        const selectedIds = isMulti ? (config.globalDefaults[field] || []).filter(id => options.some(item => item.id === id)) : [];
        const selectedValue = !isMulti ? config.globalDefaults[field] : undefined;

        const clearSelection = () => {
            updateGlobalSlot(field, undefined);
            if (!isMulti) setActiveGlobalSheetField(null);
        };

        const toggleMulti = (id: string) => {
            if (!isMulti) return;
            const next = selectedIds.includes(id)
                ? selectedIds.filter(item => item !== id)
                : [...selectedIds, id];
            updateGlobalSlot(field, next.length > 0 ? next : undefined);
        };

        return (
            <div className="modal-overlay" data-ui="modal" onClick={() => setActiveGlobalSheetField(null)}>
                <div
                    className="binding-picker-dialog"
                    role="dialog"
                    aria-modal="true"
                    aria-label={`选择${label}`}
                    onClick={(event) => event.stopPropagation()}
                >
                    <div className="binding-picker-header">
                        <button
                            type="button"
                            className="binding-picker-icon-btn"
                            onClick={() => setActiveGlobalSheetField(null)}
                            aria-label="关闭"
                        >
                            <X size={17} />
                        </button>
                        <h3 className="binding-picker-title">选择{label}</h3>
                        {isMulti ? (
                            <button
                                type="button"
                                className="binding-picker-done-btn"
                                onClick={() => setActiveGlobalSheetField(null)}
                            >
                                完成
                            </button>
                        ) : (
                            <span className="binding-picker-header-spacer" />
                        )}
                    </div>
                    <div className="binding-picker-body">
                        <div className="binding-sheet-list">
                            {folderPickerSource(field) ? renderFolderPickerOptions(
                                field,
                                id => (isMulti ? selectedIds.includes(id) : selectedValue === id),
                                id => {
                                    if (isMulti) {
                                        toggleMulti(id);
                                    } else {
                                        updateGlobalSlot(field, id);
                                        setActiveGlobalSheetField(null);
                                    }
                                },
                                !hideUnsetOption && (
                                    <button
                                        type="button"
                                        className="binding-sheet-option"
                                        data-selected={isMulti ? selectedIds.length === 0 : !selectedValue}
                                        onClick={clearSelection}
                                    >
                                        <span className="binding-sheet-check">{(isMulti ? selectedIds.length === 0 : !selectedValue) && <Check size={15} />}</span>
                                        <span className="binding-sheet-option-text">未设置</span>
                                    </button>
                                ),
                                <div className="binding-sheet-empty">暂无可选{label}，请先在对应设置页面创建。</div>,
                            ) : (<>
                            {!hideUnsetOption && (
                                <button
                                    type="button"
                                    className="binding-sheet-option"
                                    data-selected={isMulti ? selectedIds.length === 0 : !selectedValue}
                                    onClick={clearSelection}
                                >
                                    <span className="binding-sheet-check">{(isMulti ? selectedIds.length === 0 : !selectedValue) && <Check size={15} />}</span>
                                    <span className="binding-sheet-option-text">未设置</span>
                                </button>
                            )}
                            {options.length === 0 ? (
                                <div className="binding-sheet-empty">暂无可选{label}，请先在对应设置页面创建。</div>
                            ) : (
                                options.map(option => {
                                    const selected = isMulti ? selectedIds.includes(option.id) : selectedValue === option.id;
                                    return (
                                        <button
                                            key={option.id}
                                            type="button"
                                            className="binding-sheet-option"
                                            data-selected={selected}
                                            aria-pressed={selected}
                                            onClick={() => {
                                                if (isMulti) {
                                                    toggleMulti(option.id);
                                                } else {
                                                    updateGlobalSlot(field, option.id);
                                                    setActiveGlobalSheetField(null);
                                                }
                                            }}
                                        >
                                            <span className="binding-sheet-check">{selected && <Check size={15} />}</span>
                                            <span className="binding-sheet-option-text">
                                                {option.name}
                                                {option.hint ? <span className="binding-sheet-option-hint">（{option.hint}）</span> : null}
                                            </span>
                                        </button>
                                    );
                                })
                            )}
                            </>)}
                        </div>
                    </div>
                </div>
            </div>
        );
    };

    const renderSlotPickerDialog = () => {
        if (!activeSlotSheetField) return null;
        const field = activeSlotSheetField;
        const label = getBindingFieldLabel(field);
        const options = getBindingFieldOptions(field);
        const isMulti = isMultiBindingField(field);
        const selectedIds = isMulti ? ((currentSlot[field as MultiBindingField] || []).filter(id => options.some(item => item.id === id))) : [];
        const selectedValue = !isMulti ? currentSlot[field as SingleBindingField] : undefined;
        const emptyLabel = level === "global" ? "未设置" : getInheritedFieldLabel(field, inheritLabel);
        // 角色 / 应用层的身份可以多选：一个角色绑好几个面具，先点的那个是主身份
        const isIdentityMulti = field === "userIdentityId" && level !== "global";
        const identityIds = isIdentityMulti ? slotIdentityIds(currentSlot).filter(id => options.some(item => item.id === id)) : [];
        const toggleIdentity = (id: string) => {
            const next = identityIds.includes(id) ? identityIds.filter(item => item !== id) : [...identityIds, id];
            handleUpdatePatch({ userIdentityId: next[0], userIdentityIds: next.length > 1 ? next : undefined });
        };
        const showDone = isMulti || isIdentityMulti;

        const clearSelection = () => {
            if (isIdentityMulti) {
                handleUpdatePatch({ userIdentityId: undefined, userIdentityIds: undefined });
                return;
            }
            handleUpdate(field, undefined);
            if (!isMulti) setActiveSlotSheetField(null);
        };

        const toggleMulti = (id: string) => {
            if (!isMulti) return;
            const next = selectedIds.includes(id)
                ? selectedIds.filter(item => item !== id)
                : [...selectedIds, id];
            handleUpdate(field, next.length > 0 ? next : undefined);
        };

        return (
            <div className="modal-overlay" data-ui="modal" onClick={() => setActiveSlotSheetField(null)}>
                <div
                    className="binding-picker-dialog"
                    role="dialog"
                    aria-modal="true"
                    aria-label={`选择${label}`}
                    onClick={(event) => event.stopPropagation()}
                >
                    <div className="binding-picker-header">
                        <button
                            type="button"
                            className="binding-picker-icon-btn"
                            onClick={() => setActiveSlotSheetField(null)}
                            aria-label="关闭"
                        >
                            <X size={17} />
                        </button>
                        <h3 className="binding-picker-title">选择{label}</h3>
                        {showDone ? (
                            <button
                                type="button"
                                className="binding-picker-done-btn"
                                onClick={() => setActiveSlotSheetField(null)}
                            >
                                完成
                            </button>
                        ) : (
                            <span className="binding-picker-header-spacer" />
                        )}
                    </div>
                    <div className="binding-picker-body">
                        <div className="binding-sheet-list">
                            {folderPickerSource(field) ? renderFolderPickerOptions(
                                field,
                                id => (isMulti ? selectedIds.includes(id) : isIdentityMulti ? identityIds.includes(id) : selectedValue === id),
                                id => {
                                    if (isMulti) {
                                        toggleMulti(id);
                                    } else if (isIdentityMulti) {
                                        toggleIdentity(id);
                                    } else {
                                        handleUpdate(field, id);
                                        setActiveSlotSheetField(null);
                                    }
                                },
                                !(level === "global" && isRequiredGlobalField(field)) && (
                                    <button
                                        type="button"
                                        className="binding-sheet-option"
                                        data-selected={isMulti ? selectedIds.length === 0 : isIdentityMulti ? identityIds.length === 0 : !selectedValue}
                                        onClick={clearSelection}
                                    >
                                        <span className="binding-sheet-check">{(isMulti ? selectedIds.length === 0 : isIdentityMulti ? identityIds.length === 0 : !selectedValue) && <Check size={15} />}</span>
                                        <span className="binding-sheet-option-text">{emptyLabel}</span>
                                    </button>
                                ),
                                <div className="binding-sheet-empty">暂无可选{label}，请先在对应设置页面创建。</div>,
                            ) : (<>
                            {/* 全局层的 API/预设/身份不提供"未设置"（角色/应用层保留"跟随上级"） */}
                            {!(level === "global" && isRequiredGlobalField(field)) && (
                                <button
                                    type="button"
                                    className="binding-sheet-option"
                                    data-selected={isMulti ? selectedIds.length === 0 : isIdentityMulti ? identityIds.length === 0 : !selectedValue}
                                    onClick={clearSelection}
                                >
                                    <span className="binding-sheet-check">{(isMulti ? selectedIds.length === 0 : isIdentityMulti ? identityIds.length === 0 : !selectedValue) && <Check size={15} />}</span>
                                    <span className="binding-sheet-option-text">{emptyLabel}</span>
                                </button>
                            )}
                            {options.length === 0 ? (
                                <div className="binding-sheet-empty">暂无可选{label}，请先在对应设置页面创建。</div>
                            ) : (
                                options.map(option => {
                                    const selected = isMulti ? selectedIds.includes(option.id) : isIdentityMulti ? identityIds.includes(option.id) : selectedValue === option.id;
                                    return (
                                        <button
                                            key={option.id}
                                            type="button"
                                            className="binding-sheet-option"
                                            data-selected={selected}
                                            aria-pressed={selected}
                                            onClick={() => {
                                                if (isMulti) {
                                                    toggleMulti(option.id);
                                                } else if (isIdentityMulti) {
                                                    toggleIdentity(option.id);
                                                } else {
                                                    handleUpdate(field, option.id);
                                                    setActiveSlotSheetField(null);
                                                }
                                            }}
                                        >
                                            <span className="binding-sheet-check">{selected && <Check size={15} />}</span>
                                            <span className="binding-sheet-option-text">
                                                {option.name}
                                                {option.hint ? <span className="binding-sheet-option-hint">（{option.hint}）</span> : null}
                                            </span>
                                        </button>
                                    );
                                })
                            )}
                            </>)}
                        </div>
                    </div>
                </div>
            </div>
        );
    };

    const renderAuxPickerDialog = () => {
        if (!activeAuxSheetField) return null;
        const field = activeAuxSheetField;
        const label = getAuxFieldLabel(field);
        const selectedValue = getAuxValue(field);

        return (
            <div className="modal-overlay" data-ui="modal" onClick={() => setActiveAuxSheetField(null)}>
                <div
                    className="binding-picker-dialog"
                    role="dialog"
                    aria-modal="true"
                    aria-label={`选择${label}`}
                    onClick={(event) => event.stopPropagation()}
                >
                    <div className="binding-picker-header">
                        <button
                            type="button"
                            className="binding-picker-icon-btn"
                            onClick={() => setActiveAuxSheetField(null)}
                            aria-label="关闭"
                        >
                            <X size={17} />
                        </button>
                        <h3 className="binding-picker-title">选择{label}</h3>
                        <span className="binding-picker-header-spacer" />
                    </div>
                    <div className="binding-picker-body">
                        <div className="binding-sheet-list">
                            {renderFolderPickerOptions(
                                "aux",
                                id => selectedValue === id,
                                id => {
                                    updateAuxField(field, id);
                                    setActiveAuxSheetField(null);
                                },
                                <button
                                    type="button"
                                    className="binding-sheet-option"
                                    data-selected={!selectedValue}
                                    onClick={() => {
                                        updateAuxField(field, undefined);
                                        setActiveAuxSheetField(null);
                                    }}
                                >
                                    <span className="binding-sheet-check">{!selectedValue && <Check size={15} />}</span>
                                    <span className="binding-sheet-option-text">{getAuxInheritLabel(field)}</span>
                                </button>,
                                <div className="binding-sheet-empty">暂无可选 API 配置，请先在 API 设置页面创建。</div>,
                            )}
                        </div>
                    </div>
                </div>
            </div>
        );
    };

    const renderCharacterPickerDialog = () => {
        if (!showCharacterPicker) return null;
        return (
            <div className="modal-overlay" data-ui="modal" onClick={() => setShowCharacterPicker(false)}>
                <div
                    className="modal-dialog"
                    role="dialog"
                    aria-modal="true"
                    aria-label="选择角色"
                    onClick={(event) => event.stopPropagation()}
                >
                    <span className="modal-header-title">选择角色</span>
                    {characters.length === 0 ? (
                        <span className="menu-desc">暂无角色，请先在角色库中创建角色。</span>
                    ) : (
                        <div className="chat-contact-list">
                            {characters.map(char => {
                                const configured = hasCharacterBinding(char.id);
                                const name = char.name || "未命名角色";
                                return (
                                    <button
                                        key={char.id}
                                        type="button"
                                        className="chat-contact-item binding-contact-item"
                                        onClick={() => openCharacterBinding(char.id)}
                                    >
                                        <span className="chat-contact-avatar">
                                            {char.avatar ? (
                                                <img src={char.avatar} alt="" />
                                            ) : (
                                                <span className="chat-contact-avatar-fallback">
                                                    {name.charAt(0)}
                                                </span>
                                            )}
                                        </span>
                                        <span className="chat-contact-name">{name}</span>
                                        {configured && <span className="binding-contact-badge" aria-label="已配置" />}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        );
    };

    return (
        <div className="flex flex-col gap-[24px]">
            {/* Level 1: Global defaults + character action */}
            {level === "global" && (
                <>
                    <section className="flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-3">
                            <p className="settings-menu-section-title min-w-0">Global Defaults</p>
                            <button
                                type="button"
                                onClick={() => setShowCharacterPicker(true)}
                                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-[18px] bg-black px-3 text-[calc(11px*var(--app-text-scale,1))] font-bold text-white shadow-sm transition-all hover:bg-gray-800 hover:shadow-md active:scale-95 focus:outline-none"
                            >
                                <UserPlus size={14} strokeWidth={1.8} />
                                为角色配置专属绑定
                            </button>
                        </div>
                        {renderGlobalSlotCards()}
                    </section>

                    <section className="flex flex-col gap-3">
                        <p className="settings-menu-section-title">Auxiliary API</p>
                        <div className="flex flex-col gap-3">
                            {renderAuxSelect("memorySummaryApiConfigId", "记忆总结 API")}
                            {renderAuxSelect("embeddingApiConfigId", "向量召回 API")}
                            {renderAuxSelect("mixologyApiConfigId", "独家特调 API")}
                            {renderAuxSelect("musicAppApi", MUSIC_API_LABEL)}
                            {renderAuxSelect("mascotApiConfigId", "小卷助手 API")}
                            {renderAuxSelect("qaApiConfigId", "工坊 API")}
                            {renderAuxSelect("reasoningTranslateApiConfigId", "思维链翻译 API")}
                        </div>
                    </section>
                </>
            )}
            {renderGlobalPickerSheet()}
            {renderSlotPickerDialog()}
            {renderAuxPickerDialog()}
            {renderCharacterPickerDialog()}

            {/* Level 2: Character binding details */}
            {level === "character" && (
                <>
                    <section className="flex flex-col gap-3">
                        <p className="settings-menu-section-title">Character Defaults</p>
                        {renderCharacterSlotCards()}
                    </section>

                    <section className="flex flex-col gap-3">
                        <p className="settings-menu-section-title">App Bindings</p>
                        <div className="binding-app-grid">
                            {appOverrideEntries.map(app => {
                                const appSlot = getAppSpecificSlot(app.id);
                                const overrideCount = countOverrides(appSlot, app.id);
                                return (
                                    <button
                                        key={app.id}
                                        onClick={() => {
                                            setSelectedAppId(app.id);
                                            setActiveSlotSheetField(null);
                                            setLevel("app");
                                        }}
                                        className="g-card binding-app-card"
                                        style={bindingAccentStyle(app.color)}
                                        aria-label={`${app.label}应用绑定`}
                                    >
                                        <span className="binding-app-icon">
                                            {app.iconDataUrl ? (
                                                <img src={app.iconDataUrl} alt="" className="binding-app-icon-image" />
                                            ) : (
                                                <IconGlyph id={app.iconId} className="binding-app-icon-glyph" />
                                            )}
                                        </span>
                                        <span className="binding-app-label">
                                            {app.label}
                                        </span>
                                        {overrideCount > 0 && (
                                            <span className="binding-app-badge">
                                                {overrideCount}
                                            </span>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                    </section>
                </>
            )}

            {/* Level 3: App binding */}
            {level === "app" && (
                <>
                    <section className="flex flex-col gap-3">
                        <p className="settings-menu-section-title">App Binding</p>
                        {renderBindingSlotCards(currentSlot, inheritLabel, setActiveSlotSheetField, {
                            includeRegex: canBindRegexInApp(selectedAppId),
                        })}
                    </section>

                    <button
                        onClick={resetAppBinding}
                        className="ui-btn ui-btn-soft-danger flex justify-center"
                    >
                        <RotateCcw size={16} /> 重置此应用绑定
                    </button>
                </>
            )}
        </div>
    );
}
