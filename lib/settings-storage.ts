import type {
    GenerationParameterKey,
    PresetConfig,
    WorldBookConfig,
    WorldBookEntry,
    RegexConfig,
    RegexRule,
    ApiConfig,
    VoiceApiConfig,
    ImageGenerationSettings,
    OpenAiImagePreset,
    BindingConfig,
    BindingSlot,
    CharacterBinding,
    Prompt,
    PromptOrderEntry,
} from "./settings-types";
import type { UserIdentity } from "@/components/settings/user-identity";
import { createBuiltinPreset, BUILTIN_PRESET_VERSION, BUILTIN_PRESET_REACTION_PATCH, CHAT_REACTION_FORMAT_LINES, GROUP_CHAT_REACTION_FORMAT_LINES, BUILTIN_PRESET_AVATAR_PATCH, CHAT_AVATAR_FORMAT_LINES, GROUP_CHAT_AVATAR_FORMAT_LINES, BUILTIN_PRESET_RETRACT_PATCH, CHAT_RETRACT_FORMAT_LINES, GROUP_CHAT_RETRACT_FORMAT_LINES } from "./builtin-preset";
import {
    NOVELAI_DEFAULT_MODEL,
    NOVELAI_DEFAULT_NOISE_SCHEDULE,
    NOVELAI_DEFAULT_RESOLUTION,
    NOVELAI_DEFAULT_SAMPLER,
    NOVELAI_DEFAULT_SCALE,
    NOVELAI_DEFAULT_STEPS,
    normalizeNovelAiModel,
    normalizeNovelAiNoiseSchedule,
    normalizeNovelAiResolution,
    normalizeNovelAiSampler,
    normalizeNovelAiScale,
    normalizeNovelAiSteps,
} from "./novelai-image-config";
import { areTagsEqual, normalizePromptScopeTags, normalizeTags } from "./content-tag-utils";
import {
    readPresetsCache, writePresetsCache,
    writePresetsCacheAsync,
    readWorldBooksCache, writeWorldBooksCache,
    readRegexesCache, writeRegexesCache,
    hydrateSettingsDb,
} from "./settings-db";
import { pinnedFirst, withSortIndex } from "./list-order";
import { orderLikeFolders } from "./item-folders";
import { loadApiConfigFolders, loadApiConfigRootOrder } from "./api-config-folders";
import { loadWorldBookFolders, loadWorldBookRootOrder } from "./worldbook-folders";
import { loadRegexFolders, loadRegexRootOrder } from "./regex-folders";
import { kvGet, kvSet, kvRemove, registerKvMigration } from "./kv-db";
import { isGenerationParameterKey } from "./generation-parameters";

// --- Unsupported import format detection ---
export const UNSUPPORTED_IMPORT_FORMAT = "UNSUPPORTED_IMPORT_FORMAT";

/** Preset fingerprint fields never present in our exports. */
const UNSUPPORTED_PRESET_FIELDS = [
    // API/model provider fields
    "chat_completion_source", "openai_model", "claude_model", "windowai_model",
    "reverse_proxy", "proxy_password", "mancer_model", "togetherai_model",
    "ollama_model", "preset_settings_type", "api_url_scale",
    // External generation/feature fields
    "assistant_prefill", "assistant_impersonation", "claude_use_sysprompt",
    "use_makersuite_sysprompt", "squash_system_messages", "image_inlining",
    "continue_prefill", "function_calling", "seed", "n",
];

function isUnsupportedPresetFormat(obj: Record<string, unknown>): boolean {
    return UNSUPPORTED_PRESET_FIELDS.some(f => f in obj);
}

/** World book shapes with unsupported root/entry fields. */
const UNSUPPORTED_WB_ROOT_FIELDS = ["recursiveScan", "caseSensitive", "originalData", "globalSelect"];
const UNSUPPORTED_WB_ENTRY_FIELDS = ["selectiveLogic", "secondary_keys", "extensions", "characterFilter", "vectorized"];

function isUnsupportedWorldBookFormat(obj: Record<string, unknown>): boolean {
    // Root-level external fields
    if (UNSUPPORTED_WB_ROOT_FIELDS.some(f => f in obj)) return true;
    // Dictionary entries are treated as unsupported import format
    if (obj.entries && typeof obj.entries === "object" && !Array.isArray(obj.entries)) return true;
    // Check entry-level external fields
    const entries = Array.isArray(obj.entries) ? obj.entries : (obj.entries && typeof obj.entries === "object" ? Object.values(obj.entries) : []);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (entries.length > 0 && entries.some((e: any) => e && UNSUPPORTED_WB_ENTRY_FIELDS.some(f => f in e))) return true;
    return false;
}

// --- Keys ---
const API_CONFIGS_KEY = "ai_phone_api_configs_v1";
const VOICE_CONFIGS_KEY = "ai_phone_voice_configs_v1";
const IMAGE_GENERATION_SETTINGS_KEY = "ai_phone_image_generation_settings_v1";
const BINDINGS_KEY = "ai_phone_bindings_v1";
const FOLLOW_UP_CONFIG_KEY = "ai_phone_follow_up_config_v1";
const CHAT_SEND_CONFIG_KEY = "ai_phone_chat_send_config_v1";
const USER_IDENTITIES_KEY = "ai_phone_user_identities_v1";

// Legacy key for migration
const LEGACY_OVERRIDES_KEY = "ai_phone_char_settings_v1";
registerKvMigration(API_CONFIGS_KEY);
registerKvMigration(VOICE_CONFIGS_KEY);
registerKvMigration(IMAGE_GENERATION_SETTINGS_KEY);
registerKvMigration(BINDINGS_KEY);
registerKvMigration(FOLLOW_UP_CONFIG_KEY);
registerKvMigration(CHAT_SEND_CONFIG_KEY);
registerKvMigration(USER_IDENTITIES_KEY);
registerKvMigration(LEGACY_OVERRIDES_KEY);

// --- Helpers ---
function generateId(prefix: string) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function getNow() {
    return Date.now();
}

const CUSTOM_APP_PROMPT_IDENTIFIER_PREFIX = "custom_app_";
const CUSTOM_APP_PROMPT_IDENTIFIER_SEGMENT = "_prompt_";

function isCustomAppPromptIdentifier(identifier: unknown): identifier is string {
    return typeof identifier === "string"
        && identifier.startsWith(CUSTOM_APP_PROMPT_IDENTIFIER_PREFIX)
        && identifier.includes(CUSTOM_APP_PROMPT_IDENTIFIER_SEGMENT);
}

function collectCustomAppPresetPrompts(preset: PresetConfig | null | undefined): Prompt[] {
    if (!preset) return [];
    const seen = new Set<string>();
    const prompts: Prompt[] = [];
    for (const prompt of preset.prompts ?? []) {
        if (!isCustomAppPromptIdentifier(prompt.identifier) || seen.has(prompt.identifier)) continue;
        seen.add(prompt.identifier);
        prompts.push(prompt);
    }
    return prompts;
}

function collectCustomAppPromptOrder(
    preset: PresetConfig,
    customPromptIds: Set<string>,
    customPrompts: Prompt[],
): PromptOrderEntry[] {
    const seen = new Set<string>();
    const entries: PromptOrderEntry[] = [];
    for (const entry of preset.prompt_order ?? []) {
        if (!customPromptIds.has(entry.identifier) || seen.has(entry.identifier)) continue;
        seen.add(entry.identifier);
        entries.push({ identifier: entry.identifier, enabled: entry.enabled !== false });
    }
    for (const prompt of customPrompts) {
        if (seen.has(prompt.identifier)) continue;
        seen.add(prompt.identifier);
        entries.push({ identifier: prompt.identifier, enabled: prompt.enabled !== false });
    }
    return entries;
}

function preserveCustomAppPresetPrompts(fresh: PresetConfig, previous: PresetConfig | null | undefined): PresetConfig {
    const customPrompts = collectCustomAppPresetPrompts(previous);
    if (!previous || customPrompts.length === 0) return fresh;

    const customPromptIds = new Set(customPrompts.map(prompt => prompt.identifier));
    const customOrder = collectCustomAppPromptOrder(previous, customPromptIds, customPrompts);
    const basePrompts = (fresh.prompts ?? []).filter(prompt => (
        !customPromptIds.has(prompt.identifier) && !isCustomAppPromptIdentifier(prompt.identifier)
    ));
    const baseOrder = (fresh.prompt_order ?? []).filter(entry => (
        !customPromptIds.has(entry.identifier) && !isCustomAppPromptIdentifier(entry.identifier)
    ));
    const dividerIndex = baseOrder.findIndex(entry => entry.identifier === "shortTermMemory" || entry.identifier === "chatHistory");
    const promptOrder = dividerIndex >= 0
        ? [
            ...baseOrder.slice(0, dividerIndex + 1),
            ...customOrder,
            ...baseOrder.slice(dividerIndex + 1),
        ]
        : [...baseOrder, ...customOrder];

    return {
        ...fresh,
        prompts: [...basePrompts, ...customPrompts],
        prompt_order: promptOrder,
    };
}


// --- Presets ──────────────────────────────────────────

export function loadPresets(): PresetConfig[] {
    if (typeof window === "undefined") return [];
    try {
        const cachedPresets = readPresetsCache();
        const presets: PresetConfig[] = cachedPresets.map(stripDeprecatedPresetFields);
        let shouldPersistCleanup = JSON.stringify(cachedPresets) !== JSON.stringify(presets);

        // Ensure built-in preset exists and is up-to-date
        const existingBuiltin = presets.find(p => p.builtIn);
        if (existingBuiltin && applyBuiltinPresetPatches(existingBuiltin)) {
            shouldPersistCleanup = true;
        }
        if (!existingBuiltin) {
            const builtin = createBuiltinPreset();
            presets.unshift(builtin);
            savePresets(presets);
            shouldPersistCleanup = false;
        } else if ((existingBuiltin.builtInVersion ?? 0) < BUILTIN_PRESET_VERSION) {
            const fresh = preserveCustomAppPresetPrompts(createBuiltinPreset(), existingBuiltin);
            fresh.id = existingBuiltin.id;
            const idx = presets.indexOf(existingBuiltin);
            presets[idx] = fresh;
            savePresets(presets);
            shouldPersistCleanup = false;
        } else if (shouldPersistCleanup) {
            savePresets(presets);
        }

        return pinnedFirst(presets);
    } catch {
        return [];
    }
}

/** 在某一节（### 标题）后面插一节；没有这一节就插在结尾的闭合标签前，再没有就接在最后 */
function insertPresetSectionAfter(content: string, anchorHeading: string, sectionLines: readonly string[]): string {
    const section = sectionLines.join("\n");
    const anchor = content.indexOf(anchorHeading);
    if (anchor !== -1) {
        const next = content.indexOf("\n###", anchor + anchorHeading.length);
        if (next !== -1) {
            const before = content.slice(0, next).replace(/\n+$/, "");
            return `${before}\n\n${section}\n${content.slice(next)}`;
        }
    }
    const closing = content.match(/\n?<\/[a-z_]+>\s*$/);
    if (closing?.index !== undefined) {
        return `${content.slice(0, closing.index).replace(/\n+$/, "")}\n\n${section}\n${content.slice(closing.index)}`;
    }
    return content.trim() ? `${content.replace(/\n+$/, "")}\n\n${section}` : content;
}

/**
 * 内置预设的一次性补丁：新功能只往对应条目里加一节，不升 BUILTIN_PRESET_VERSION（升版本会整份重写、自定义全丢）。
 * 每个补丁只打一次（记在 builtInPatches）；用户之后自己删掉这一节也不会再加回来。返回有没有改动。
 */
function applyBuiltinPresetPatches(preset: PresetConfig): boolean {
    const applied = new Set(preset.builtInPatches || []);
    // 按顺序打：后面的补丁接在前面那节后面
    const patches = [
        { id: BUILTIN_PRESET_REACTION_PATCH, heading: "### 回应", anchor: "### 引用", chat: CHAT_REACTION_FORMAT_LINES, group: GROUP_CHAT_REACTION_FORMAT_LINES },
        { id: BUILTIN_PRESET_AVATAR_PATCH, heading: "### 换头像", anchor: "### 回应", chat: CHAT_AVATAR_FORMAT_LINES, group: GROUP_CHAT_AVATAR_FORMAT_LINES },
        { id: BUILTIN_PRESET_RETRACT_PATCH, heading: "### 撤回", anchor: "### 换头像", chat: CHAT_RETRACT_FORMAT_LINES, group: GROUP_CHAT_RETRACT_FORMAT_LINES },
    ];
    let changed = false;
    for (const patch of patches) {
        if (applied.has(patch.id)) continue;
        preset.prompts = (preset.prompts || []).map(prompt => {
            const content = typeof prompt.content === "string" ? prompt.content : "";
            if (content.includes(patch.heading)) return prompt;
            if (prompt.identifier === "chat_output_format") {
                return { ...prompt, content: insertPresetSectionAfter(content, patch.anchor, patch.chat) };
            }
            if (prompt.identifier === "group_chat_format") {
                return { ...prompt, content: insertPresetSectionAfter(content, patch.anchor, patch.group) };
            }
            return prompt;
        });
        applied.add(patch.id);
        changed = true;
    }
    if (changed) preset.builtInPatches = [...applied];
    return changed;
}

/** Reset the built-in preset to factory defaults. */
export function resetBuiltinPreset(): void {
    const presets = loadPresets();
    const idx = presets.findIndex(p => p.builtIn);
    const previous = idx >= 0 ? presets[idx] : null;
    const fresh = preserveCustomAppPresetPrompts(createBuiltinPreset(), previous);
    if (idx >= 0) {
        fresh.id = presets[idx].id; // preserve ID to avoid binding breakage
        presets[idx] = fresh;
    } else {
        presets.unshift(fresh);
    }
    savePresets(presets);
}

/** 把采样参数规整到 2 位小数，保留 undefined（泛型保持原字段的可选性）。 */
function round2<T extends number | undefined>(value: T): T {
    return (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) / 100 : value) as T;
}

function stripDeprecatedPresetFields(preset: PresetConfig & { fold_tags?: unknown }): PresetConfig {
    const { fold_tags: _foldTags, ...rest } = preset;
    return {
        ...rest,
        // 采样浮点参数规整为 2 位小数：滑块 step="any" 会产生 1.7000000000000002 这类长浮点，
        // 这里在加载时一并清洗老数据（loadPresets 的 shouldPersistCleanup 会自动回写）。
        temperature: round2(rest.temperature),
        top_p: round2(rest.top_p),
        min_p: round2(rest.min_p),
        top_a: round2(rest.top_a),
        repetition_penalty: round2(rest.repetition_penalty),
        frequency_penalty: round2(rest.frequency_penalty),
        presence_penalty: round2(rest.presence_penalty),
        prompts: rest.prompts.map(({ injection_order: _injectionOrder, ...prompt }) => normalizePresetPromptScope(prompt)),
        // 老数据里可能只有 prompts 没有 prompt_order（早期新建/导入的预设）。
        // 这里按数组顺序补齐：界面和组装器从此读的是同一份顺序表。
        prompt_order: rest.prompt_order?.length
            ? rest.prompt_order
            : rest.prompts.map(p => ({ identifier: p.identifier, enabled: p.enabled })),
    };
}

function normalizePresetPromptScope(prompt: Prompt): Prompt {
    const legacyTags = prompt.tags && prompt.tags.length > 0
        ? prompt.tags
        : [
            ...(prompt.featureTag ? [prompt.featureTag] : []),
            ...(prompt.followUpOnly ? (prompt.featureTag ? ["followup"] : ["chat", "followup"]) : []),
        ];
    const normalizedTags = normalizePromptScopeTags(legacyTags);
    return {
        ...prompt,
        tags: normalizedTags,
        featureTag: undefined,
        followUpOnly: undefined,
    };
}

export function savePresets(presets: PresetConfig[]): void {
    if (typeof window === "undefined") return;
    writePresetsCache(withSortIndex(presets.map(stripDeprecatedPresetFields)));
    // 统一变更通知：预设管理器直接编辑保存此前不发事件，挂载中的聊天页（流式预览
    // 标签配置等）拿不到新配置，最终清洗按新预设、预览按旧预设。监听方刷新是幂等的。
    window.dispatchEvent(new CustomEvent("settings-presets-updated"));
}

export async function savePresetsAsync(presets: PresetConfig[]): Promise<void> {
    if (typeof window === "undefined") return;
    await writePresetsCacheAsync(withSortIndex(presets.map(stripDeprecatedPresetFields)));
    window.dispatchEvent(new CustomEvent("settings-presets-updated"));
}

export async function ensureSettingsStorageHydrated(): Promise<void> {
    await hydrateSettingsDb();
}

export function createPreset(name: string): PresetConfig {
    const now = getNow();
    return {
        id: generateId("preset"),
        name,
        description: "",
        createdAt: now,
        updatedAt: now,
        temperature: 1,
        top_p: 1,
        top_k: 0,
        frequency_penalty: 0,
        presence_penalty: 0,
        repetition_penalty: 1,
        openai_max_tokens: 0,
        openai_max_context: 100000,
        story_summary_tag: "summary",
        prompts: [],
        // 新建预设从第一天起就带上顺序表，避免出现「有条目但没有 order」的中间态
        prompt_order: [],
    };
}

export function parsePresetFromJson(text: string, fallbackName: string = "导入的预设"): PresetConfig | null {
    try {
        const obj = JSON.parse(text);
        if (!obj || typeof obj !== "object") return null;

        if (isUnsupportedPresetFormat(obj)) throw new Error(UNSUPPORTED_IMPORT_FORMAT);

        const preset = createPreset(obj.name || fallbackName);

        // Extract basic fields
        if (typeof obj.temperature === "number") preset.temperature = obj.temperature;
        if (typeof obj.top_p === "number") preset.top_p = obj.top_p;
        if (typeof obj.top_k === "number") preset.top_k = obj.top_k;
        if (typeof obj.frequency_penalty === "number") preset.frequency_penalty = obj.frequency_penalty;
        if (typeof obj.presence_penalty === "number") preset.presence_penalty = obj.presence_penalty;
        if (typeof obj.repetition_penalty === "number") preset.repetition_penalty = obj.repetition_penalty;
        if (typeof obj.openai_max_tokens === "number") preset.openai_max_tokens = obj.openai_max_tokens;
        if (typeof obj.openai_max_context === "number") preset.openai_max_context = obj.openai_max_context;
        if (Array.isArray(obj.enabled_generation_parameters)) {
            preset.enabled_generation_parameters = Array.from(
                new Set<GenerationParameterKey>(obj.enabled_generation_parameters.filter(isGenerationParameterKey)),
            );
        }
        // New preset globals
        if (typeof obj.top_a === "number") preset.top_a = obj.top_a;
        if (typeof obj.min_p === "number") preset.min_p = obj.min_p;
        if (typeof obj.wrap_in_quotes === "boolean") preset.wrap_in_quotes = obj.wrap_in_quotes;
        if (typeof obj.names_behavior === "number") preset.names_behavior = obj.names_behavior;
        if (typeof obj.send_if_empty === "string") preset.send_if_empty = obj.send_if_empty;
        if (typeof obj.impersonation_prompt === "string") preset.impersonation_prompt = obj.impersonation_prompt;
        if (typeof obj.new_chat_prompt === "string") preset.new_chat_prompt = obj.new_chat_prompt;
        if (typeof obj.new_group_chat_prompt === "string") preset.new_group_chat_prompt = obj.new_group_chat_prompt;
        if (typeof obj.new_example_chat_prompt === "string") preset.new_example_chat_prompt = obj.new_example_chat_prompt;
        if (typeof obj.continue_nudge_prompt === "string") preset.continue_nudge_prompt = obj.continue_nudge_prompt;
        if (typeof obj.group_nudge_prompt === "string") preset.group_nudge_prompt = obj.group_nudge_prompt;
        if (typeof obj.bias_preset_selected === "string") preset.bias_preset_selected = obj.bias_preset_selected;
        if (typeof obj.max_context_unlocked === "boolean") preset.max_context_unlocked = obj.max_context_unlocked;
        if (typeof obj.wi_format === "string") preset.wi_format = obj.wi_format;
        if (typeof obj.scenario_format === "string") preset.scenario_format = obj.scenario_format;
        if (typeof obj.personality_format === "string") preset.personality_format = obj.personality_format;
        if (typeof obj.story_summary_tag === "string") preset.story_summary_tag = obj.story_summary_tag;
        // 思维链标签解析与剔除文本（导出走整对象展开，导入这里必须逐项接住，否则配置静默丢失）
        if (typeof obj.thinking_tag === "string") preset.thinking_tag = obj.thinking_tag;
        if (typeof obj.online_thinking_tag === "string") preset.online_thinking_tag = obj.online_thinking_tag;
        if (typeof obj.online_thinking_enabled === "boolean") preset.online_thinking_enabled = obj.online_thinking_enabled;
        if (typeof obj.offline_thinking_enabled === "boolean") preset.offline_thinking_enabled = obj.offline_thinking_enabled;
        if (Array.isArray(obj.strip_texts)) {
            preset.strip_texts = obj.strip_texts.filter((item: unknown): item is string => typeof item === "string");
        }

        // Parse prompts if array
        if (Array.isArray(obj.prompts)) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            preset.prompts = obj.prompts.map((p: any) => normalizePresetPromptScope({
                identifier: p.identifier || p.name || `prompt_${Date.now()}_${Math.random().toString(36).slice(2)}`,
                name: String(p.name || "未命名"),
                role: String(p.role || "system"),
                content: String(p.content || ""),
                injection_depth: Number(p.injection_depth) || 0,
                enabled: p.enabled !== false,
                system_prompt: Boolean(p.system_prompt || false),
                marker: Boolean(p.marker || false),
                forbid_overrides: Boolean(p.forbid_overrides || false),
                injection_position: Number(p.injection_position) || 0,
                featureTag: p.featureTag || undefined,
                followUpOnly: p.followUpOnly === true ? true : undefined,
                tags: Array.isArray(p.tags) && p.tags.length > 0 ? p.tags.map(String) : undefined,
            }));
        }

        // Parse prompt_order from the current flat export format.
        if (Array.isArray(obj.prompt_order)) {
            const rawOrder: Array<{ identifier: string; enabled?: unknown }> =
                (obj.prompt_order as unknown[]).filter((entry: unknown): entry is { identifier: string; enabled?: unknown } =>
                    !!entry && typeof entry === "object" && typeof (entry as { identifier?: unknown }).identifier === "string"
                );
            if (rawOrder.length > 0) {
                preset.prompt_order = rawOrder.map((entry) => {
                    return {
                        identifier: String(entry.identifier),
                        enabled: entry.enabled !== false,
                    };
                });
            }
        }

        // 导入的 JSON 没带顺序表时，按 prompts 数组顺序补一份，
        // 保证界面看到的顺序和组装时用的顺序永远是同一份。
        if (!preset.prompt_order?.length && preset.prompts.length > 0) {
            preset.prompt_order = preset.prompts.map(p => ({ identifier: p.identifier, enabled: p.enabled }));
        }

        return preset;
    } catch (e) {
        if (e instanceof Error && e.message === UNSUPPORTED_IMPORT_FORMAT) throw e;
        return null;
    }
}

// --- WorldBooks ──────────────────────────────────────────

export function loadWorldBooks(): WorldBookConfig[] {
    if (typeof window === "undefined") return [];
    return orderLikeFolders(pinnedFirst([...readWorldBooksCache()]), loadWorldBookFolders(), loadWorldBookRootOrder());
}

export function saveWorldBooks(books: WorldBookConfig[]): void {
    if (typeof window === "undefined") return;
    writeWorldBooksCache(withSortIndex(books));
}

export function createWorldBook(name: string): WorldBookConfig {
    const now = getNow();
    return {
        id: generateId("wb"),
        name,
        description: "",
        createdAt: now,
        updatedAt: now,
        entries: []
    };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseWorldBookEntry(e: any): WorldBookEntry {
    // Resolve key: support arrays, strings, and fallback field names
    let key = "";
    if (Array.isArray(e.key)) {
        key = e.key.join(",");
    } else {
        key = String(e.key ?? e.keysecondary ?? e.keyword ?? e.keys?.join(",") ?? "");
    }
    // Merge disable/disabled/enabled: entry is disabled if disable=true OR enabled=false
    const isDisabled = Boolean(e.disable || e.disabled || false) || (e.enabled === false);
    return {
        uid: e.uid ? String(e.uid) : String(e.id || generateId("wb-entry")),
        key,
        content: String(e.content ?? ""),
        comment: String(e.comment ?? ""),
        use_regex: Boolean(e.use_regex || e.isRegex || false),
        disable: isDisabled,
        constant: Boolean(e.constant || false),
        position: e.position !== undefined ? (typeof e.position === "string" && /^\d+$/.test(e.position) ? Number(e.position) : e.position) : "before_char",
        depth: Number(e.depth) || 0,
        probability: Number(e.probability) || 100,
        useProbability: Boolean(e.useProbability || false),
        role: Number(e.role) || 0,
        insertion_order: Number(e.order ?? e.insertion_order ?? 50),
    };
}

export function parseWorldBookFromJson(text: string): WorldBookConfig | null {
    try {
        const obj = JSON.parse(text);
        if (!obj || typeof obj !== "object") return null;

        if (isUnsupportedWorldBookFormat(obj)) throw new Error(UNSUPPORTED_IMPORT_FORMAT);

        const wb = createWorldBook(obj.name || "导入的世界书");
        if (Array.isArray(obj.entries)) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const parsedEntries = obj.entries.map((e: any) => parseWorldBookEntry(e));

            // Note: some formats might use dictionary-shaped entries.
            wb.entries = parsedEntries;
        } else if (typeof obj.entries === "object" && obj.entries !== null) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const parsedEntries = Object.values(obj.entries).map((e: any) => parseWorldBookEntry(e));
            wb.entries = parsedEntries;
        }

        return wb;
    } catch (e) {
        if (e instanceof Error && e.message === UNSUPPORTED_IMPORT_FORMAT) throw e;
        return null;
    }
}

// --- Regexes ──────────────────────────────────────────

function normalizeRegexRuleTags(tags: unknown): string[] | undefined {
    const normalized = normalizeTags(tags);
    if (!normalized) return undefined;
    if (areTagsEqual(normalized, ["chat"])) return ["chat", "text"];
    if (areTagsEqual(normalized, ["group_chat"])) return ["group_chat", "text"];
    return normalized;
}

/** 多选范围的每一组照单组那样迁移、去重 */
function normalizeRegexRuleTagSets(value: unknown): string[][] {
    if (!Array.isArray(value)) return [];
    const sets: string[][] = [];
    for (const raw of value) {
        const set = normalizeRegexRuleTags(raw);
        if (set && !sets.some((existing) => areTagsEqual(existing, set))) sets.push(set);
    }
    return sets;
}

function normalizeRegexRuleScope(rule: RegexRule): RegexRule {
    if (rule.tagSets !== undefined) {
        const tagSets = normalizeRegexRuleTagSets(rule.tagSets);
        // 只剩一组就退回单选；两组以上 tags 放第一组，旧版本至少还认得这一组
        if (tagSets.length < 2) return normalizeRegexRuleScope({ ...rule, tags: tagSets[0] ?? rule.tags, tagSets: undefined });
        const same = rule.tagSets.length === tagSets.length
            && rule.tagSets.every((set, index) => areTagsEqual(set, tagSets[index]))
            && !!rule.tags && areTagsEqual(rule.tags, tagSets[0]);
        return same ? rule : { ...rule, tags: tagSets[0], tagSets };
    }

    const currentTags = normalizeTags(rule.tags);
    const nextTags = normalizeRegexRuleTags(rule.tags);

    if (!nextTags) {
        return rule.tags === undefined ? rule : { ...rule, tags: undefined };
    }

    if (currentTags && areTagsEqual(currentTags, nextTags)) return rule;
    return { ...rule, tags: nextTags };
}

function normalizeRegexGroupScopes(group: RegexConfig): RegexConfig {
    const currentRules = group.rules || [];
    const rules = currentRules.map(normalizeRegexRuleScope);
    return rules.every((rule, index) => rule === currentRules[index])
        ? group
        : { ...group, rules };
}

export function loadRegexes(): RegexConfig[] {
    if (typeof window === "undefined") return [];
    try {
        // 和世界书一样：置顶的在前，按设置页里拖出来的顺序（IndexedDB 读回来是按 id 排的）
        return orderLikeFolders(pinnedFirst(readRegexesCache().map(normalizeRegexGroupScopes)), loadRegexFolders(), loadRegexRootOrder());
    } catch {
        return [];
    }
}

export function saveRegexes(regexes: RegexConfig[]): void {
    if (typeof window === "undefined") return;
    writeRegexesCache(withSortIndex(regexes));
    window.dispatchEvent(new CustomEvent("settings-regexes-updated"));
}

export function createRegexGroup(name: string): RegexConfig {
    const now = getNow();
    return {
        id: generateId("regex"),
        name,
        description: "",
        createdAt: now,
        updatedAt: now,
        rules: []
    };
}

export function parseRegexFromJson(text: string, fallbackName: string = "导入的正则组"): RegexConfig | null {
    try {
        const obj = JSON.parse(text);
        if (!obj) return null;

        let rulesArray = [];
        if (Array.isArray(obj)) {
            // Raw array of rules is an unsupported import format.
            throw new Error(UNSUPPORTED_IMPORT_FORMAT);
        } else if (obj.rules && Array.isArray(obj.rules)) {
            // Group format: { name, rules: [...] } — our format
            rulesArray = obj.rules;
        } else if (obj.findRegex || obj.scriptName) {
            // Single regex script object without group wrapper is unsupported.
            throw new Error(UNSUPPORTED_IMPORT_FORMAT);
        } else {
            return null; // Don't know how to parse
        }

        // Determine group name: JSON name > filename > first rule's scriptName > default
        const groupName = obj.name || obj.scriptName || fallbackName
            || (rulesArray[0]?.scriptName ? String(rulesArray[0].scriptName) : "导入的正则组");

        const group = createRegexGroup(groupName);
        if (obj.description) group.description = String(obj.description);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        group.rules = rulesArray.map((r: any) => {
            // --- placement mapping ---
            // Some imports use promptOnly/markdownOnly flags alongside placement array.
            // If only promptOnly is set and placement is missing, default to [1] (input).
            let placement: number[] = Array.isArray(r.placement) ? r.placement.map(Number) : [1];
            if (r.promptOnly && !r.markdownOnly && placement.length === 0) {
                placement = [1];
            }

            // --- trimStrings ---
            let trimStrings: string[] | undefined;
            if (Array.isArray(r.trimStrings) && r.trimStrings.length > 0) {
                trimStrings = r.trimStrings.map(String);
            }

            return {
                id: r.id || generateId("regex-rule"),
                scriptName: String(r.scriptName || r.name || "未命名规则"),
                findRegex: String(r.findRegex || r.regex || ""),
                replaceString: String(r.replaceString || r.replace || ""),
                tags: normalizeRegexRuleTags(r.tags),
                ...(Array.isArray(r.tagSets) ? { tagSets: r.tagSets } : {}),
                disabled: Boolean(r.disabled || false),
                placement,
                trimStrings,
                markdownOnly: r.markdownOnly === true ? true : undefined,
                promptOnly: r.promptOnly === true ? true : undefined,
                runOnEdit: r.runOnEdit === true ? true : undefined,
                substituteRegex: typeof r.substituteRegex === "number" ? r.substituteRegex : undefined,
                minDepth: typeof r.minDepth === "number" && !isNaN(r.minDepth) ? r.minDepth : undefined,
                maxDepth: typeof r.maxDepth === "number" && !isNaN(r.maxDepth) ? r.maxDepth : undefined,
            };
        });

        return group;
    } catch (e) {
        if (e instanceof Error && e.message === UNSUPPORTED_IMPORT_FORMAT) throw e;
        return null;
    }
}

// --- API Configs ──────────────────────────────────────────

type LegacyApiConfig = ApiConfig & {
    toolProtocol?: "text" | "openai-compatible" | "anthropic" | "gemini";
};

function normalizeApiConfig(config: LegacyApiConfig): ApiConfig {
    const rest: Partial<LegacyApiConfig> = { ...config };
    delete rest.toolProtocol;
    return {
        ...(rest as ApiConfig),
        enableNativeTools: typeof config.enableNativeTools === "boolean"
            ? config.enableNativeTools
            : true,
        preventEmptyGenerateRambling: typeof config.preventEmptyGenerateRambling === "boolean"
            ? config.preventEmptyGenerateRambling
            : true,
    };
}

export function loadApiConfigs(): ApiConfig[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(API_CONFIGS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw) as LegacyApiConfig[];
        return Array.isArray(parsed)
            ? orderLikeFolders(pinnedFirst(parsed.map(normalizeApiConfig)), loadApiConfigFolders(), loadApiConfigRootOrder())
            : [];
    } catch {
        return [];
    }
}

export function saveApiConfigs(configs: ApiConfig[]): void {
    if (typeof window === "undefined") return;
    kvSet(API_CONFIGS_KEY, JSON.stringify(configs.map(normalizeApiConfig)));
}

// --- Voice Configs ──────────────────────────────────────────

export function loadVoiceConfigs(): VoiceApiConfig[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(VOICE_CONFIGS_KEY);
        if (!raw) return [];
        return JSON.parse(raw) as VoiceApiConfig[];
    } catch {
        return [];
    }
}

export function saveVoiceConfigs(configs: VoiceApiConfig[]): void {
    if (typeof window === "undefined") return;
    kvSet(VOICE_CONFIGS_KEY, JSON.stringify(configs));
}

// --- Image Generation Settings ──────────────────────────────────────────

export const DEFAULT_NOVELAI_PRESET: import("./settings-types").NovelAiPreset = {
    id: "preset_default_anime",
    name: "默认动漫预设",
    model: NOVELAI_DEFAULT_MODEL,
    resolution: NOVELAI_DEFAULT_RESOLUTION,
    steps: NOVELAI_DEFAULT_STEPS,
    scale: NOVELAI_DEFAULT_SCALE,
    sampler: NOVELAI_DEFAULT_SAMPLER,
    noiseSchedule: NOVELAI_DEFAULT_NOISE_SCHEDULE,
    positivePrompt: "masterpiece, best quality, amazing quality, very aesthetic, absurdres",
    negativePrompt: "lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality, normal quality, jpeg artifacts, signature, watermark, username, blurry, artist name",
    qualityToggle: true,
    smea: false,
    smeaDyn: false,
};

export const DEFAULT_IMAGE_GENERATION_SETTINGS: ImageGenerationSettings = {
    enabled: false,
    provider: "openai",
    requestMode: "direct",
    apiKey: "",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-image-2",
    size: "1024x1024",
    quality: "auto",
    extraPrompt: "",
    novelai: {
        apiKey: "",
        activePresetId: DEFAULT_NOVELAI_PRESET.id,
        presets: [DEFAULT_NOVELAI_PRESET],
    },
    characterReferences: {},
    imageHosting: {
        provider: "none",
        imgbbApiKey: "",
        defaultExpirationSeconds: 0,
        maxUploadBytes: 900 * 1024,
        autoConvertToWebp: true,
        allowMascotUpload: false,
    },
};

function normalizeNovelAiPreset(preset: Partial<import("./settings-types").NovelAiPreset> | null | undefined, index: number): import("./settings-types").NovelAiPreset {
    return {
        id: typeof preset?.id === "string" && preset.id.trim() ? preset.id.trim() : `preset_nai_${Date.now()}_${index}`,
        name: typeof preset?.name === "string" && preset.name.trim() ? preset.name.trim() : `预设 ${index + 1}`,
        model: normalizeNovelAiModel(preset?.model),
        resolution: normalizeNovelAiResolution(preset?.resolution),
        steps: normalizeNovelAiSteps(preset?.steps),
        scale: normalizeNovelAiScale(preset?.scale),
        sampler: normalizeNovelAiSampler(preset?.sampler),
        noiseSchedule: normalizeNovelAiNoiseSchedule(preset?.noiseSchedule),
        positivePrompt: typeof preset?.positivePrompt === "string" ? preset.positivePrompt : DEFAULT_NOVELAI_PRESET.positivePrompt,
        negativePrompt: typeof preset?.negativePrompt === "string" ? preset.negativePrompt : DEFAULT_NOVELAI_PRESET.negativePrompt,
        qualityToggle: preset?.qualityToggle !== false,
        smea: preset?.smea === true,
        smeaDyn: preset?.smeaDyn === true,
    };
}

function normalizeOpenAiPreset(preset: Partial<OpenAiImagePreset> | null | undefined, index: number): OpenAiImagePreset {
    return {
        id: typeof preset?.id === "string" && preset.id.trim() ? preset.id.trim() : `preset_openai_${Date.now()}_${index}`,
        name: typeof preset?.name === "string" && preset.name.trim() ? preset.name.trim() : "默认方案",
        requestMode: preset?.requestMode === "server" || preset?.requestMode === "direct" ? preset.requestMode : DEFAULT_IMAGE_GENERATION_SETTINGS.requestMode,
        apiKey: typeof preset?.apiKey === "string" ? preset.apiKey : "",
        baseUrl: typeof preset?.baseUrl === "string" ? preset.baseUrl : DEFAULT_IMAGE_GENERATION_SETTINGS.baseUrl,
        model: typeof preset?.model === "string" ? preset.model : DEFAULT_IMAGE_GENERATION_SETTINGS.model,
        size: typeof preset?.size === "string" ? preset.size : DEFAULT_IMAGE_GENERATION_SETTINGS.size,
        quality: typeof preset?.quality === "string" ? preset.quality : DEFAULT_IMAGE_GENERATION_SETTINGS.quality,
        extraPrompt: typeof preset?.extraPrompt === "string" ? preset.extraPrompt : "",
    };
}

function normalizeImageGenerationSettings(settings: Partial<ImageGenerationSettings> | null | undefined): ImageGenerationSettings {
    const refs = settings?.characterReferences && typeof settings.characterReferences === "object"
        ? settings.characterReferences
        : {};
    const provider = settings?.provider === "novelai" ? "novelai" : "openai";
    const requestMode = settings?.requestMode === "server" || settings?.requestMode === "direct"
        ? settings.requestMode
        : DEFAULT_IMAGE_GENERATION_SETTINGS.requestMode;
    const hosting: Partial<ImageGenerationSettings["imageHosting"]> = settings?.imageHosting && typeof settings.imageHosting === "object"
        ? settings.imageHosting
        : {};
    const hostingProvider = hosting.provider === "imgbb" ? "imgbb" : "none";
    const defaultExpirationSeconds = typeof hosting.defaultExpirationSeconds === "number"
        ? Math.max(0, Math.min(15552000, Math.floor(hosting.defaultExpirationSeconds)))
        : DEFAULT_IMAGE_GENERATION_SETTINGS.imageHosting.defaultExpirationSeconds;
    const maxUploadBytes = typeof hosting.maxUploadBytes === "number"
        ? Math.max(64 * 1024, Math.min(32 * 1024 * 1024, Math.floor(hosting.maxUploadBytes)))
        : DEFAULT_IMAGE_GENERATION_SETTINGS.imageHosting.maxUploadBytes;

    const rawOpenAiPresets = settings?.openaiPresets;
    const openaiPresets = Array.isArray(rawOpenAiPresets) && rawOpenAiPresets.length > 0
        ? rawOpenAiPresets.map((preset, index) => normalizeOpenAiPreset(preset, index))
        : [normalizeOpenAiPreset({
            id: "preset_openai_default",
            name: "默认方案",
            requestMode,
            apiKey: settings?.apiKey,
            baseUrl: settings?.baseUrl,
            model: settings?.model,
            size: settings?.size,
            quality: settings?.quality,
            extraPrompt: settings?.extraPrompt,
        }, 0)];
    const activeOpenAiPresetId = typeof settings?.activeOpenAiPresetId === "string"
        && openaiPresets.some(preset => preset.id === settings.activeOpenAiPresetId)
        ? settings.activeOpenAiPresetId
        : openaiPresets[0].id;
    const activeOpenAiPreset = openaiPresets.find(preset => preset.id === activeOpenAiPresetId) || openaiPresets[0];

    const rawNai = settings?.novelai;
    let naiPresets = Array.isArray(rawNai?.presets) && rawNai.presets.length > 0
        ? rawNai.presets.map((p, idx) => normalizeNovelAiPreset(p, idx))
        : [DEFAULT_NOVELAI_PRESET];
    let activePresetId = typeof rawNai?.activePresetId === "string" ? rawNai.activePresetId : naiPresets[0].id;
    if (!naiPresets.some(p => p.id === activePresetId)) {
        activePresetId = naiPresets[0].id;
    }

    const novelai: import("./settings-types").NovelAiSettings = {
        apiKey: typeof rawNai?.apiKey === "string" ? rawNai.apiKey : "",
        activePresetId,
        presets: naiPresets,
    };

    return {
        ...DEFAULT_IMAGE_GENERATION_SETTINGS,
        ...(settings || {}),
        provider,
        requestMode: activeOpenAiPreset.requestMode,
        apiKey: activeOpenAiPreset.apiKey,
        baseUrl: activeOpenAiPreset.baseUrl,
        model: activeOpenAiPreset.model,
        size: activeOpenAiPreset.size,
        quality: activeOpenAiPreset.quality,
        extraPrompt: activeOpenAiPreset.extraPrompt,
        openaiPresets,
        activeOpenAiPresetId,
        novelai,
        characterReferences: refs,
        imageHosting: {
            ...DEFAULT_IMAGE_GENERATION_SETTINGS.imageHosting,
            ...hosting,
            provider: hostingProvider,
            defaultExpirationSeconds,
            maxUploadBytes,
            autoConvertToWebp: hosting.autoConvertToWebp !== false,
            allowMascotUpload: hosting.allowMascotUpload === true,
            imgbbApiKey: typeof hosting.imgbbApiKey === "string" ? hosting.imgbbApiKey : "",
        },
    };
}

export function loadImageGenerationSettings(): ImageGenerationSettings {
    if (typeof window === "undefined") return { ...DEFAULT_IMAGE_GENERATION_SETTINGS };
    try {
        const raw = kvGet(IMAGE_GENERATION_SETTINGS_KEY);
        if (!raw) return { ...DEFAULT_IMAGE_GENERATION_SETTINGS };
        return normalizeImageGenerationSettings(JSON.parse(raw) as Partial<ImageGenerationSettings>);
    } catch {
        return { ...DEFAULT_IMAGE_GENERATION_SETTINGS };
    }
}

export function saveImageGenerationSettings(settings: ImageGenerationSettings): void {
    if (typeof window === "undefined") return;
    kvSet(IMAGE_GENERATION_SETTINGS_KEY, JSON.stringify(normalizeImageGenerationSettings(settings)));
    window.dispatchEvent(new CustomEvent("settings-image-generation-updated"));
}

// --- Binding Config ──────────────────────────────────────────

const DEFAULT_BINDING_CONFIG: BindingConfig = {
    globalDefaults: {},
    appDefaults: {},
    characterBindings: []
};

function normalizeBindingConfig(config: BindingConfig): { config: BindingConfig; changed: boolean } {
    let changed = false;
    const characterBindings = config.characterBindings.map(binding => {
        const appOverrides = { ...binding.appOverrides } as Record<string, BindingSlot | undefined>;
        if (appOverrides.weibo) {
            if (!appOverrides.game) appOverrides.game = appOverrides.weibo;
            delete appOverrides.weibo;
            changed = true;
        }
        if (appOverrides.fortune) {
            if (!appOverrides.interview_magazine) appOverrides.interview_magazine = appOverrides.fortune;
            delete appOverrides.fortune;
            changed = true;
        }
        if (appOverrides.forum) {
            if (!appOverrides.cocreate) appOverrides.cocreate = appOverrides.forum;
            delete appOverrides.forum;
            changed = true;
        }
        return { ...binding, appOverrides: appOverrides as CharacterBinding["appOverrides"] };
    });
    return {
        config: {
            ...config,
            appDefaults: config.appDefaults && typeof config.appDefaults === "object" ? config.appDefaults : {},
            characterBindings,
        },
        changed,
    };
}

export function loadBindingConfig(): BindingConfig {
    if (typeof window === "undefined") return { ...DEFAULT_BINDING_CONFIG };
    try {
        const raw = kvGet(BINDINGS_KEY);
        if (!raw) {
            // Attempt migration from legacy overrides
            const migrated = migrateLegacyOverrides();
            if (migrated) {
                saveBindingConfig(migrated, false);
                return migrated;
            }
            return { ...DEFAULT_BINDING_CONFIG };
        }
        const normalized = normalizeBindingConfig(JSON.parse(raw) as BindingConfig);
        if (normalized.changed) saveBindingConfig(normalized.config, false);
        return normalized.config;
    } catch {
        return { ...DEFAULT_BINDING_CONFIG };
    }
}

export function saveBindingConfig(config: BindingConfig, notify: boolean = true): void {
    if (typeof window === "undefined") return;
    kvSet(BINDINGS_KEY, JSON.stringify(config));
    if (notify) window.dispatchEvent(new CustomEvent("settings-bindings-updated"));
}

/**
 * 全局默认绑定「所见即所得」：API 配置 / 预设 / 用户身份三项不再有"未设置"态。
 * 未设置（或指向已删除对象）时，把实际兜底值写进存储——API=第一个配置、
 * 预设=内置预设、身份=列表第一条——让绑定界面显示的就是实际生效的，
 * 消灭"没绑却悄悄用了第一个"的静默兜底（多身份用户曾因此身份错乱进记忆）。
 * 列表为空的项保持缺省。应用启动和绑定界面加载时各跑一次即可，不在热路径调用。
 */
export function ensureGlobalBindingDefaults(): void {
    if (typeof window === "undefined") return;
    const config = loadBindingConfig();
    const global = config.globalDefaults;
    let changed = false;

    const apiConfigs = loadApiConfigs();
    if (apiConfigs.length > 0 && !apiConfigs.some(c => c.id === global.apiConfigId)) {
        global.apiConfigId = apiConfigs[0].id;
        changed = true;
    }
    const presets = loadPresets();
    if (presets.length > 0 && !presets.some(p => p.id === global.presetId)) {
        global.presetId = (presets.find(p => p.builtIn) ?? presets[0]).id;
        changed = true;
    }
    const identities = loadUserIdentities();
    if (identities.length > 0 && !identities.some(i => i.id === global.userIdentityId)) {
        global.userIdentityId = identities[0].id;
        changed = true;
    }

    if (changed) saveBindingConfig(config);
}

/**
 * 删除 API 配置后清理绑定里的悬空引用。
 * 不清理的话，指向已删除配置的绑定会让配置解析抛错（剧情模式曾因此整页白屏）。
 */
export function removeApiConfigReferences(apiConfigId: string): void {
    const config = loadBindingConfig();
    let changed = false;
    const cleanSlot = (slot: BindingSlot): BindingSlot => {
        if (slot.apiConfigId !== apiConfigId) return slot;
        changed = true;
        const { apiConfigId: _removed, ...rest } = slot;
        return rest;
    };
    const cleanSlotMap = <T extends Partial<Record<string, BindingSlot>>>(slots: T): T => {
        const next: Partial<Record<string, BindingSlot>> = {};
        for (const [key, slot] of Object.entries(slots)) {
            next[key] = slot ? cleanSlot(slot) : slot;
        }
        return next as T;
    };
    const next: BindingConfig = {
        ...config,
        globalDefaults: cleanSlot(config.globalDefaults),
        characterBindings: config.characterBindings.map(binding => ({
            ...binding,
            defaults: cleanSlot(binding.defaults),
            appOverrides: cleanSlotMap(binding.appOverrides),
        })),
    };
    if (config.appDefaults) next.appDefaults = cleanSlotMap(config.appDefaults);
    const auxFields = [
        "memorySummaryApiConfigId",
        "embeddingApiConfigId",
        "mascotApiConfigId",
        "qaApiConfigId",
        "reasoningTranslateApiConfigId",
        "mixologyApiConfigId",
    ] as const;
    for (const field of auxFields) {
        if (next[field] === apiConfigId) {
            delete next[field];
            changed = true;
        }
    }
    if (changed) saveBindingConfig(next);
}

export function getCharacterBinding(config: BindingConfig, characterId: string): CharacterBinding {
    const existing = config.characterBindings.find(b => b.characterId === characterId);
    if (existing) return existing;
    return { characterId, defaults: {}, appOverrides: {} };
}

export function setCharacterBinding(config: BindingConfig, binding: CharacterBinding): BindingConfig {
    const index = config.characterBindings.findIndex(b => b.characterId === binding.characterId);
    const newBindings = [...config.characterBindings];
    if (index >= 0) {
        newBindings[index] = binding;
    } else {
        newBindings.push(binding);
    }
    return { ...config, characterBindings: newBindings };
}

/**
 * Cascade resolution: global defaults → character defaults → app overrides.
 * undefined/empty fields mean "inherit from parent level".
 */
export function resolveBinding(
    config: BindingConfig,
    characterId?: string,
    appId?: string
): BindingSlot {
    const global = config.globalDefaults;

    // Start with global defaults
    const resolved: BindingSlot = {
        apiConfigId: global.apiConfigId,
        voiceConfigId: global.voiceConfigId,
        presetId: global.presetId,
        userIdentityId: global.userIdentityId,
        userIdentityIds: global.userIdentityIds && global.userIdentityIds.length > 1 ? [...global.userIdentityIds] : undefined,
        worldBookIds: global.worldBookIds ? [...global.worldBookIds] : undefined,
        regexIds: global.regexIds ? [...global.regexIds] : undefined,
    };

    const applySlot = (slot: BindingSlot): void => {
        if (slot.apiConfigId) resolved.apiConfigId = slot.apiConfigId;
        if (slot.voiceConfigId) resolved.voiceConfigId = slot.voiceConfigId;
        if (slot.presetId) resolved.presetId = slot.presetId;
        if (slot.userIdentityId) {
            resolved.userIdentityId = slot.userIdentityId;
            // 绑了好几个身份就整组换上；只绑一个时把上一层的多选也盖掉
            resolved.userIdentityIds = slot.userIdentityIds && slot.userIdentityIds.length > 1 ? [...slot.userIdentityIds] : undefined;
        }
        if (slot.worldBookIds && slot.worldBookIds.length > 0) resolved.worldBookIds = [...slot.worldBookIds];
        if (slot.regexIds && slot.regexIds.length > 0) resolved.regexIds = [...slot.regexIds];
    };

    if (!characterId) return resolved;

    // Apply character defaults
    const charBinding = config.characterBindings.find(b => b.characterId === characterId);
    if (charBinding) {
        applySlot(charBinding.defaults);
    }

    if (appId && config.appDefaults?.[appId]) {
        applySlot(config.appDefaults[appId]!);
    }

    if (appId && charBinding?.appOverrides[appId]) {
        applySlot(charBinding.appOverrides[appId]!);
    }

    return resolved;
}

/**
 * Resolve auxiliary API config for system features.
 * Falls back to global default apiConfigId if not explicitly set.
 */
export function resolveAuxiliaryApiConfig(
    field: "memorySummaryApiConfigId" | "embeddingApiConfigId" | "mascotApiConfigId" | "reasoningTranslateApiConfigId" | "qaApiConfigId"
): ApiConfig | null {
    const config = loadBindingConfig();
    const apiConfigs = loadApiConfigs();
    const auxId = config[field];
    if (auxId) {
        const found = apiConfigs.find(c => c.id === auxId);
        if (found) return found;
    }
    // Fallback: global default API config
    if (config.globalDefaults.apiConfigId) {
        return apiConfigs.find(c => c.id === config.globalDefaults.apiConfigId) ?? null;
    }
    return null;
}

// --- Migration from legacy CharacterSettingsOverride ---

type LegacyOverride = {
    characterId: string;
    presetId?: string;
    worldBookId?: string;
    regexId?: string;
};

// --- Follow-up Config ──────────────────────────────────────────

export type FollowUpConfig = {
    prompt: string;              // 追发提示词，支持 {{count}} {{delay}} 占位符
    anxietyThreshold: number;    // 触发阈值（默认 50，0-100）
    anxietyFieldName: string;    // 状态值字段名（默认 "焦虑值"）
    anxietyMinDelay: number;     // 最短延迟 秒（焦虑=100 时，默认 15）
    anxietyMaxDelay: number;     // 最长延迟 秒（焦虑=阈值时，默认 180）
};

export type ChatSendConfig = {
    multiSendGapMs: number;      // 连续多发消息间隙（毫秒）
};

const DEFAULT_FOLLOW_UP_PROMPT = `你已经在未收到{{user}}回复的情况下主动发送了{{count}}条消息。距你上次发消息已过{{delay}}秒。请根据{{char}}的性格决定是静默还是继续发消息。
如果继续发消息，内容应该自然，遵循chat_output_format的格式，不要重复之前说过的话。
如果决定静默，只输出状态值和内心想法，不输出任何聊天消息。`;


export function getDefaultFollowUpConfig(): FollowUpConfig {
    return {
        prompt: DEFAULT_FOLLOW_UP_PROMPT,
        anxietyThreshold: 50,
        anxietyFieldName: "焦虑值",
        anxietyMinDelay: 15,
        anxietyMaxDelay: 180,
    };
}

export function getDefaultChatSendConfig(): ChatSendConfig {
    return {
        multiSendGapMs: 1500,
    };
}

export function loadFollowUpConfig(): FollowUpConfig {
    if (typeof window === "undefined") return getDefaultFollowUpConfig();
    try {
        const raw = kvGet(FOLLOW_UP_CONFIG_KEY);
        if (!raw) return getDefaultFollowUpConfig();
        const parsed = JSON.parse(raw) as Partial<FollowUpConfig>;
        const defaults = getDefaultFollowUpConfig();
        return {
            prompt: typeof parsed.prompt === "string" && parsed.prompt.trim() ? parsed.prompt : defaults.prompt,
            anxietyThreshold: typeof parsed.anxietyThreshold === "number" ? Math.max(0, Math.min(100, parsed.anxietyThreshold)) : defaults.anxietyThreshold,
            anxietyFieldName: typeof parsed.anxietyFieldName === "string" && parsed.anxietyFieldName.trim() ? parsed.anxietyFieldName : defaults.anxietyFieldName,
            anxietyMinDelay: typeof parsed.anxietyMinDelay === "number" ? Math.max(5, Math.min(300, parsed.anxietyMinDelay)) : defaults.anxietyMinDelay,
            anxietyMaxDelay: typeof parsed.anxietyMaxDelay === "number" ? Math.max(15, Math.min(600, parsed.anxietyMaxDelay)) : defaults.anxietyMaxDelay,
        };
    } catch {
        return getDefaultFollowUpConfig();
    }
}

export function saveFollowUpConfig(config: FollowUpConfig): void {
    if (typeof window === "undefined") return;
    kvSet(FOLLOW_UP_CONFIG_KEY, JSON.stringify(config));
}

export function loadChatSendConfig(): ChatSendConfig {
    if (typeof window === "undefined") return getDefaultChatSendConfig();
    try {
        const raw = kvGet(CHAT_SEND_CONFIG_KEY);
        if (!raw) return getDefaultChatSendConfig();
        const parsed = JSON.parse(raw) as Partial<ChatSendConfig>;
        const defaults = getDefaultChatSendConfig();
        return {
            multiSendGapMs: typeof parsed.multiSendGapMs === "number"
                ? Math.max(500, Math.min(10000, Math.round(parsed.multiSendGapMs / 500) * 500))
                : defaults.multiSendGapMs,
        };
    } catch {
        return getDefaultChatSendConfig();
    }
}

export function saveChatSendConfig(config: ChatSendConfig): void {
    if (typeof window === "undefined") return;
    const normalized = {
        multiSendGapMs: Math.max(500, Math.min(10000, Math.round(config.multiSendGapMs / 500) * 500)),
    };
    kvSet(CHAT_SEND_CONFIG_KEY, JSON.stringify(normalized));
}

// --- User Identities ──────────────────────────────────────────

export function loadUserIdentities(): UserIdentity[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(USER_IDENTITIES_KEY);
        if (!raw) return [];
        return JSON.parse(raw) as UserIdentity[];
    } catch {
        return [];
    }
}

export function saveUserIdentities(identities: UserIdentity[]): void {
    if (typeof window === "undefined") return;
    kvSet(USER_IDENTITIES_KEY, JSON.stringify(identities));
}

/**
 * Resolve user identity through the binding cascade:
 *   global defaults → character defaults → app overrides.
 * Falls back to first identity if binding has no userIdentityId set.
 */
export function resolveUserIdentity(characterId?: string, appId?: string): UserIdentity | null {
    const identities = loadUserIdentities();
    if (identities.length === 0) return null;
    const config = loadBindingConfig();
    const resolved = resolveBinding(config, characterId, appId);
    if (resolved.userIdentityId) {
        return identities.find(i => i.id === resolved.userIdentityId) || identities[0];
    }
    return identities[0];
}

/**
 * 这个角色（在这个应用里）绑的全部身份：一个角色可以绑好几个面具，我一个人演几个人。
 * 第一个就是 resolveUserIdentity 给的那个；只绑了一个时返回一个。
 */
export function resolveUserIdentities(characterId?: string, appId?: string): UserIdentity[] {
    const primary = resolveUserIdentity(characterId, appId);
    if (!primary) return [];
    const resolved = resolveBinding(loadBindingConfig(), characterId, appId);
    const ids = resolved.userIdentityIds || [];
    if (ids.length < 2 || ids[0] !== primary.id) return [primary];
    const identities = loadUserIdentities();
    const list = ids.map(id => identities.find(identity => identity.id === id)).filter((identity): identity is UserIdentity => Boolean(identity));
    return list.length > 1 ? list : [primary];
}

/** 几个身份的名字连起来当 {{user}}：「小满、阿澈」 */
export function joinUserIdentityNames(identities: UserIdentity[], fallback = "用户"): string {
    const names = identities.map(identity => identity.name?.trim()).filter(Boolean);
    return names.length > 0 ? names.join("、") : fallback;
}

// --- Migration from legacy CharacterSettingsOverride ---

function migrateLegacyOverrides(): BindingConfig | null {
    if (typeof window === "undefined") return null;
    try {
        const raw = kvGet(LEGACY_OVERRIDES_KEY);
        if (!raw) return null;

        const legacyOverrides = JSON.parse(raw) as LegacyOverride[];
        if (!Array.isArray(legacyOverrides) || legacyOverrides.length === 0) return null;

        const config: BindingConfig = {
            globalDefaults: {},
            appDefaults: {},
            characterBindings: legacyOverrides.map(o => ({
                characterId: o.characterId,
                defaults: {
                    presetId: o.presetId,
                    worldBookIds: o.worldBookId ? [o.worldBookId] : undefined,
                    regexIds: o.regexId ? [o.regexId] : undefined,
                },
                appOverrides: {}
            }))
        };

        return config;
    } catch {
        return null;
    }
}
