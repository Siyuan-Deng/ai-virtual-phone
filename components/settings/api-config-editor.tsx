"use client";

// API 配置的编辑页（底部弹出那张）：设置 → API 设置里点一个配置，和各 App 里选 API 的列表左滑「编辑」，
// 打开的都是这一张。改动随手存（和原来一样），右上角对勾、左上角 × 只是关掉（新建的点 × 才删掉）。
// 拉到的模型列表、测试结果按配置 id 记在这里，关掉再打开还在。

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, Check, Copy, RefreshCw, Rss, SquarePen, X } from "lucide-react";
import type { ApiConfig } from "@/lib/settings-types";
import { loadApiConfigs, saveApiConfigs } from "@/lib/settings-storage";
import { loadApiConfigFolders, type ApiConfigFolder } from "@/lib/api-config-folders";
import { generateEmbedding, isEmbeddingModelName } from "@/lib/memory-embedding";
import { determineBaseUrl, simpleLLMCall } from "@/lib/api-helpers";
import { Toggle, Input } from "@/components/ui/form";
import { Alert } from "@/components/ui/feedback";
import { SwipeActionRow, useSwipeActions } from "@/components/ui/swipe-actions";

type TestResult = { success: boolean; message: string };

const fetchedModelsCache = new Map<string, string[]>();
const testResultCache = new Map<string, TestResult>();

/** 配置删了：拉到的模型、测试结果一起忘掉 */
export function forgetApiConfigEditorCache(id: string): void {
    fetchedModelsCache.delete(id);
    testResultCache.delete(id);
}

function getNativeToolProtocolLabel(config: ApiConfig): string {
    if (config.provider === "Anthropic" && !config.baseUrl) return "Anthropic";
    if (config.provider === "Google") return "Gemini";
    return "OpenAI-compatible";
}

/** 复制一份放在原来那份后面（同一个文件夹，不置顶）；返回副本 */
export function makeApiConfigCopy(configs: ApiConfig[], config: ApiConfig): { next: ApiConfig[]; copy: ApiConfig } {
    const copy: ApiConfig = {
        ...config,
        id: `config-${Date.now()}`,
        name: `${config.name || config.provider} 副本`,
        pinned: undefined,
    };
    const index = configs.findIndex(c => c.id === config.id);
    const next = [...configs];
    next.splice(index < 0 ? next.length : index + 1, 0, copy);
    return { next, copy };
}

async function fetchModelNames(config: ApiConfig): Promise<string[]> {
    const baseUrl = determineBaseUrl(config);
    if (!baseUrl) throw new Error("缺少 Base URL");
    if (!config.apiKey) throw new Error("缺少 API Key");

    // Gemini 原生协议（/v1beta）：URL 用 ?key= 鉴权，响应是 { models: [{ name }] }
    // OpenAI 兼容（/v1）：Authorization: Bearer + 响应是 { data: [{ id }] }
    const isGoogleNative = config.provider === "Google";
    // 用户常把完整端点填进 Base URL（如 .../v1/embeddings、.../v1/chat/completions），
    // 拼 /models 前剥掉这类端点后缀；已以 /models 结尾则原样使用。
    const modelsBase = baseUrl
        .replace(/\/$/, "")
        .replace(/\/(chat\/completions|completions|embeddings|messages)$/i, "");
    const modelsUrl = /\/models$/i.test(modelsBase) ? modelsBase : `${modelsBase}/models`;
    const url = isGoogleNative
        ? `${modelsUrl}?key=${encodeURIComponent(config.apiKey)}`
        : modelsUrl;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (!isGoogleNative) headers["Authorization"] = `Bearer ${config.apiKey}`;

    const response = await fetch(url, { method: "GET", headers });

    if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error?.message || `HTTP error! status: ${response.status}`);
    }

    const data = await response.json();
    if (isGoogleNative && Array.isArray(data?.models)) {
        // Gemini 原生：name 可能是 "models/gemini-2.5-pro" 或纯名字
        return data.models.map((m: { name: string }) => (m.name || "").replace(/^models\//, ""));
    }
    if (Array.isArray(data?.data)) return data.data.map((m: { id: string }) => m.id);
    throw new Error("返回数据格式不符合预期");
}

async function runConnectionTest(config: ApiConfig): Promise<TestResult> {
    if (!config.defaultModel) return { success: false, message: "请先输入或选择默认模型" };
    try {
        // 向量模型配置：测 /embeddings 端点。原来一律测 /chat/completions，
        // 导致 embedding 配置永远 404「测试失败」。
        if (isEmbeddingModelName(config.defaultModel)) {
            const embedding = await generateEmbedding("你好", config, { throwOnError: true });
            if (!embedding) throw new Error("接口未返回向量数据");
            return { success: true, message: `测试成功! 向量模型可用，维度 ${embedding.length}` };
        }
        const result = await simpleLLMCall(
            config,
            [{ role: "user", content: "你好" }],
            // Cap (not spend): reasoning models (deepseek-reasoner / gemini-pro 等) burn
            // tokens on hidden reasoning first, so a tiny cap leaves the visible
            // content empty and the test falsely fails (finishReason=length).
            // 4096 covers heavy thinkers; a "你好" reply still stops well before it.
            { temperature: 0.2, max_tokens: 4096 },
        );
        if (result.error || !result.content) {
            throw new Error(result.error || "模型返回了空内容");
        }
        const reply = result.content.replace(/\s+/g, " ").trim();
        const preview = reply.length > 80 ? `${reply.slice(0, 80)}...` : reply;
        return { success: true, message: `测试成功! 模型回复: ${preview}` };
    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        return { success: false, message: `测试失败: ${msg}` };
    }
}

/** 编辑页本身。父组件按 config.id 给 key，换了配置（比如复制后打开副本）就是新的一张 */
export function ApiConfigEditorSheet({
    config,
    folders,
    isNew = false,
    onUpdate,
    onDuplicate,
    onCancel,
    onDone,
}: {
    config: ApiConfig | undefined;
    folders: ApiConfigFolder[];
    isNew?: boolean;
    onUpdate: (updates: Partial<ApiConfig>) => void;
    onDuplicate: () => void;
    /** 左上角 × */
    onCancel: () => void;
    /** 右上角对勾 */
    onDone: () => void;
}) {
    const configId = config?.id ?? "";
    const [fetchedModels, setFetchedModels] = useState<string[] | undefined>(() => fetchedModelsCache.get(configId));
    const [testResult, setTestResult] = useState<TestResult | undefined>(() => testResultCache.get(configId));
    const [isFetching, setIsFetching] = useState(false);
    const [isTesting, setIsTesting] = useState(false);

    const showResult = (result: TestResult) => {
        testResultCache.set(configId, result);
        setTestResult(result);
    };

    const fetchModels = async (target: ApiConfig) => {
        setIsFetching(true);
        showResult({ success: false, message: "" });
        try {
            const names = await fetchModelNames(target);
            fetchedModelsCache.set(target.id, names);
            setFetchedModels(names);
            showResult({ success: true, message: `成功获取 ${names.length} 个模型` });
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            showResult({ success: false, message: `拉取失败: ${msg}` });
            fetchedModelsCache.set(target.id, []);
            setFetchedModels([]);
        } finally {
            setIsFetching(false);
        }
    };

    const testConnection = async (target: ApiConfig) => {
        if (!target.defaultModel) {
            showResult({ success: false, message: "请先输入或选择默认模型" });
            return;
        }
        setIsTesting(true);
        showResult({ success: false, message: "" });
        try {
            showResult(await runConnectionTest(target));
        } finally {
            setIsTesting(false);
        }
    };

    return (
        <div className="modal-overlay modal-overlay-bottom">
            <div className="modal-sheet" data-ui="modal-sheet">
                <div className="modal-header" data-ui="modal-header">
                    <button onClick={onCancel} className="modal-header-btn modal-header-btn-muted"><X size={18} /></button>
                    <span className="modal-header-title">{isNew ? "添加配置" : "编辑配置"}</span>
                    <button onClick={onDone} className="modal-header-btn modal-header-btn-action"><Check size={18} /></button>
                </div>

                <div className="modal-body hide-scrollbar flex flex-col gap-4 pb-10" data-ui="modal-body">
                    {config ? (
                        <>
                            <div className="flex flex-col gap-1">
                                <label className="menu-desc ml-1">配置名称 (Name)</label>
                                <Input
                                    type="text"
                                    value={config.name || ""}
                                    onChange={(e) => onUpdate({ name: e.target.value })}
                                    placeholder="例如: 我的 OpenAI"
                                />
                            </div>
                            {folders.length > 0 && (
                                <div className="flex flex-col gap-1">
                                    <label className="menu-desc ml-1">所在文件夹</label>
                                    <select
                                        value={config.folderId && folders.some(f => f.id === config.folderId) ? config.folderId : ""}
                                        onChange={(e) => onUpdate({ folderId: e.target.value || undefined })}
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
                                <label className="menu-desc ml-1">服务商 (Provider)</label>
                                <select
                                    value={config.provider}
                                    onChange={(e) => onUpdate({ provider: e.target.value })}
                                    className="ui-select"
                                >
                                    <option value="OpenAI">OpenAI</option>
                                    <option value="Anthropic">Anthropic</option>
                                    <option value="Google">Google Gemini</option>
                                    <option value="DeepSeek">DeepSeek</option>
                                    <option value="Groq">Groq</option>
                                    <option value="OpenRouter">OpenRouter</option>
                                    <option value="Moonshot">Kimi (Moonshot)</option>
                                    <option value="Zhipu">Zhipu (GLM)</option>
                                    <option value="SiliconFlow">SiliconFlow</option>
                                    <option value="TogetherAI">Together AI</option>
                                    <option value="Custom">自定义 (Custom)</option>
                                </select>
                            </div>

                            {/* Custom 必填 Base URL；其他 provider 可选填中转站地址 */}
                            <div className="flex flex-col gap-1">
                                <label className="menu-desc ml-1">
                                    Base URL {config.provider === "Custom" ? "（必填）" : "（可选，留空用官方端点）"}
                                    {config.provider === "Google" && (
                                        <span style={{ color: "#888", marginLeft: 6, fontSize: "0.85em" }}>
                                            中转站填 https://xxx/v1beta 走原生协议
                                        </span>
                                    )}
                                </label>
                                <Input
                                    type="url"
                                    value={config.baseUrl || ""}
                                    onChange={(e) => onUpdate({ baseUrl: e.target.value })}
                                    placeholder={
                                        config.provider === "Custom"
                                            ? "https://api.example.com/v1"
                                            : config.provider === "Google"
                                                ? "https://your-proxy.example.com/v1beta"
                                                : "默认用官方端点，留空即可"
                                    }
                                />
                            </div>

                            <div className="flex flex-col gap-1">
                                <label className="menu-desc ml-1">API Key</label>
                                <Input
                                    type="password"
                                    value={config.apiKey}
                                    onChange={(e) => onUpdate({ apiKey: e.target.value })}
                                    placeholder="sk-..."
                                />
                            </div>

                            {/* 中转站才有：填了系统访问令牌，卡片上显示的是整个账户的余额 */}
                            {config.baseUrl?.trim() && (
                                <div className="flex flex-col gap-1">
                                    <label className="menu-desc ml-1">查余额用的系统访问令牌（可选）</label>
                                    <Input
                                        type="password"
                                        value={config.balanceAccessToken || ""}
                                        onChange={(e) => onUpdate({ balanceAccessToken: e.target.value || undefined })}
                                        placeholder="中转站后台「安全设置」里生成"
                                    />
                                    {/* 新版 new-api 的令牌（nap_ 开头）自带是谁，不用再填用户 ID，这一格就不放了 */}
                                    <span className="menu-desc ml-1 whitespace-normal leading-[1.45]">
                                        在中转站后台「安全设置」里生成，要有读资料的权限。只勾选资料权限，不要勾选管理 API Key、钱包、账户安全设置等权限。
                                    </span>
                                </div>
                            )}

                            <div className="flex flex-col gap-1">
                                <label className="menu-desc ml-1">默认模型 (Default Model)</label>
                                <div className="flex gap-2">
                                    {fetchedModels && fetchedModels.length > 0 ? (
                                        <select
                                            value={config.defaultModel}
                                            onChange={(e) => onUpdate({ defaultModel: e.target.value })}
                                            className="ui-select flex-1"
                                        >
                                            <option value="">请选择模型...</option>
                                            {fetchedModels.map(m => (
                                                <option key={m} value={m}>{m}</option>
                                            ))}
                                        </select>
                                    ) : (
                                        <input
                                            type="text"
                                            value={config.defaultModel}
                                            onChange={(e) => onUpdate({ defaultModel: e.target.value })}
                                            placeholder="gpt-4o, claude-3-opus..."
                                            className="ui-input flex-1"
                                        />
                                    )}
                                </div>
                            </div>

                            <div className="flex gap-3 mt-1">
                                <button
                                    onClick={() => fetchModels(config)}
                                    disabled={isFetching}
                                    className="ui-btn ui-btn ui-btn-soft-action flex-1"
                                >
                                    <RefreshCw size={16} className={isFetching ? "animate-spin" : ""} />
                                    {isFetching ? "拉取中..." : "拉取模型列表"}
                                </button>

                                <button
                                    onClick={() => testConnection(config)}
                                    disabled={isTesting}
                                    className="ui-btn ui-btn ui-btn-success flex-1"
                                >
                                    <Rss size={16} className={isTesting ? "animate-spin" : ""} />
                                    {isTesting ? "测试中..." : "测试连接"}
                                </button>
                            </div>

                            {testResult && testResult.message && (
                                <Alert variant={testResult.success ? "success" : "danger"}>
                                    <AlertCircle size={16} className="mt-[2px] shrink-0" />
                                    <span className="break-all leading-[1.5]">{testResult.message}</span>
                                </Alert>
                            )}

                            <div className="ui-toggle-row mt-2">
                                <span className="menu-label font-medium">置顶</span>
                                <Toggle checked={config.pinned === true} onChange={(v) => onUpdate({ pinned: v || undefined })} />
                            </div>

                            <div
                                className="ui-toggle-row mt-2 overflow-visible"
                                style={{ display: "block", position: "relative", height: "auto", flexShrink: 0, padding: "14px 76px 14px 16px" }}
                            >
                                <span className="menu-label font-medium">启用原生工具调用</span>
                                <span className="menu-desc whitespace-normal break-words leading-[1.45]">
                                    开启后自动选择该服务商可用的原生工具格式（当前：{getNativeToolProtocolLabel(config)}）；关闭后使用文本动作协议。
                                </span>
                                <span style={{ position: "absolute", top: 0, bottom: 0, right: 16, display: "flex", alignItems: "center" }}>
                                    <Toggle
                                        checked={config.enableNativeTools !== false}
                                        onChange={(v) => onUpdate({ enableNativeTools: v })}
                                    />
                                </span>
                            </div>

                            <div className="ui-toggle-row mt-2">
                                <span className="menu-label font-medium">启用图像识别</span>
                                <Toggle checked={config.enableImageRecognition} onChange={(v) => onUpdate({ enableImageRecognition: v })} />
                            </div>

                            <div className="ui-toggle-row mt-2">
                                <span className="flex min-w-0 flex-col">
                                    <span className="menu-label font-medium">防胡言乱语</span>
                                    <span className="menu-desc">防止没有用户输入时胡言乱语</span>
                                </span>
                                <Toggle
                                    checked={config.preventEmptyGenerateRambling === true}
                                    onChange={(v) => onUpdate({ preventEmptyGenerateRambling: v })}
                                />
                            </div>
                            <button type="button" onClick={onDuplicate} className="ui-btn ui-btn-soft-action mt-2 w-full">
                                <Copy size={16} /> 复制这个配置
                            </button>
                        </>
                    ) : null}
                </div>
            </div>
        </div>
    );
}

/**
 * 各 App 里打开的编辑页：直接读写存着的 API 配置。挂到手机外壳上，侧栏、抽屉里打开也盖满整屏。
 * skin：有自己一套配色的 App（独家特调）挂到自己根上、套一层换颜色变量的类，不弹出一张白的
 */
function ApiConfigQuickEditor({ configId, skin, onSwitch, onClose }: { configId: string; skin?: ApiPickerSkin; onSwitch: (id: string) => void; onClose: () => void }) {
    const [configs, setConfigs] = useState<ApiConfig[]>(() => loadApiConfigs());
    const folders = useMemo(() => loadApiConfigFolders(), []);
    const [host, setHost] = useState<HTMLElement | null>(null);
    useEffect(() => {
        setHost((skin ? document.querySelector<HTMLElement>(skin.host) : null) ?? document.querySelector<HTMLElement>(".phone-shell") ?? document.body);
    }, [skin]);
    const config = configs.find(c => c.id === configId);

    const persist = (next: ApiConfig[]) => {
        setConfigs(next);
        saveApiConfigs(next);
    };

    if (!host) return null;
    // portal 出去的点击、按下在 React 里还会冒泡回列表那边（弹窗遮罩点一下就关、抽屉拖动），这里挡住
    const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
    return createPortal(
        <div className={skin?.className} style={{ display: "contents" }} onClick={stop} onPointerDown={stop} onTouchStart={stop}>
        <ApiConfigEditorSheet
            key={configId}
            config={config}
            folders={folders}
            onUpdate={(updates) => persist(configs.map(c => (c.id === configId ? { ...c, ...updates } : c)))}
            onDuplicate={() => {
                if (!config) return;
                const { next, copy } = makeApiConfigCopy(configs, config);
                persist(next);
                onSwitch(copy.id);
            }}
            onCancel={onClose}
            onDone={onClose}
        />
        </div>,
        host,
    );
}

// ── 各 App 里选 API 的列表：一行左滑出「复制 / 编辑」 ──

const API_SWIPE_WIDTH = 104; // 两个 52px 按钮

/** 选 API 弹窗和编辑页换一身颜色：className 套在最外层（改 Float 的颜色变量），编辑页挂到 host 上 */
export type ApiPickerSkin = { className: string; host: string };

/**
 * 选 API 的列表（聊天 / 阅读 / 手记的弹窗、剧情侧栏、悬浮快捷键）共用：
 * wrap(id, 行) 包上左滑；行被点时先问 allowPick(id)（刚滑过或有一行开着就只收起，不算选）；
 * editor 放在列表旁边渲染；revision 在复制、编辑完之后变，列表拿它重新读名字。
 * flat：行是一条条分隔线的平铺列表（剧情侧栏、悬浮快捷键），不要圆角；skin 见 ApiPickerSkin
 */
export function useApiRowSwipe(options?: { flat?: boolean; skin?: ApiPickerSkin }) {
    const swipe = useSwipeActions(API_SWIPE_WIDTH, { squeeze: true });
    const [editingId, setEditingId] = useState<string | null>(null);
    const [revision, setRevision] = useState(0);

    const allowPick = () => {
        if (swipe.consumeClickSuppression()) return false;
        if (swipe.openId) {
            swipe.close();
            return false;
        }
        return true;
    };

    const duplicate = (id: string) => {
        const configs = loadApiConfigs();
        const config = configs.find(c => c.id === id);
        if (!config) return;
        saveApiConfigs(makeApiConfigCopy(configs, config).next);
        setRevision(value => value + 1);
    };

    const wrap = (id: string, row: ReactNode) => (
        <SwipeActionRow
            key={id}
            controller={swipe}
            id={id}
            className={options?.flat ? "api-row-swipe api-row-swipe-flat" : "api-row-swipe"}
            actions={(
                <>
                    <button type="button" className="ui-swipe-action" data-variant="api-copy" onClick={() => { swipe.close(); duplicate(id); }}>
                        <Copy size={15} strokeWidth={2} />
                        <span>复制</span>
                    </button>
                    <button type="button" className="ui-swipe-action" data-variant="api-edit" onClick={() => { swipe.close(); setEditingId(id); }}>
                        <SquarePen size={15} strokeWidth={2} />
                        <span>编辑</span>
                    </button>
                </>
            )}
        >
            {row}
        </SwipeActionRow>
    );

    const editor = editingId ? (
        <ApiConfigQuickEditor
            configId={editingId}
            skin={options?.skin}
            onSwitch={(id) => { setEditingId(id); setRevision(value => value + 1); }}
            onClose={() => { setEditingId(null); setRevision(value => value + 1); }}
        />
    ) : null;

    return { wrap, allowPick, editor, revision };
}
