// lib/mixology/gen-params.ts
// 独家特调 · 独立预设参数（吧台 / 对局页右上角齿轮里那个开关）。
// 关着（默认）：温度、长度这些跟着 Float 的全局默认预设走；
// 打开：独家特调用自己存的这一套，外面的预设一个字都不改，外面改了也不影响这里。

import { kvGet, kvSet, registerKvMigration } from "../kv-db";
import { GENERATION_PARAMETER_KEYS, isGenerationParameterKey, resolveEnabledGenerationParameters } from "../generation-parameters";
import { createPreset } from "../settings-storage";
import type { GenerationParameterKey, PresetConfig } from "../settings-types";

const GEN_PARAMS_KEY = "mixology-gen-params";
registerKvMigration(GEN_PARAMS_KEY);

export type MixGenParams = {
    /** 每一项的数值（没勾发送的也留着，再勾上还是原来的数） */
    values: Record<GenerationParameterKey, number>;
    /** 勾了的才随请求发出去 */
    send: GenerationParameterKey[];
};

export type MixGenParamSpec = {
    key: GenerationParameterKey;
    label: string;
    min: number;
    max: number;
    step: number;
    decimals: number;
    /** 没勾的时候右边写什么 */
    offText: string;
};

/** 名字和范围都跟设置 → 预设里那一页一致；Max Tokens 能直接打更大的数 */
export const MIX_GEN_PARAM_SPECS: readonly MixGenParamSpec[] = [
    { key: "temperature", label: "Temperature", min: 0, max: 2, step: 0.05, decimals: 2, offText: "不发送" },
    { key: "top_p", label: "Top P", min: 0, max: 1, step: 0.05, decimals: 2, offText: "不发送" },
    { key: "top_k", label: "Top K", min: 0, max: 500, step: 1, decimals: 0, offText: "不发送" },
    { key: "min_p", label: "Min P", min: 0, max: 1, step: 0.01, decimals: 2, offText: "不发送" },
    { key: "top_a", label: "Top A", min: 0, max: 1, step: 0.01, decimals: 2, offText: "不发送" },
    { key: "repetition_penalty", label: "重复惩罚", min: 1, max: 2, step: 0.05, decimals: 2, offText: "不发送" },
    { key: "frequency_penalty", label: "频率惩罚", min: 0, max: 2, step: 0.05, decimals: 2, offText: "不发送" },
    { key: "presence_penalty", label: "存在惩罚", min: 0, max: 2, step: 0.05, decimals: 2, offText: "不发送" },
    { key: "max_tokens", label: "Max Tokens", min: 1, max: 200000, step: 256, decimals: 0, offText: "自动" },
];

const DEFAULT_MAX_TOKENS = 4096;

/** 照着一份预设抄出来（打开开关时用）：抄完发出去的和抄之前一样 */
export function mixGenParamsFromPreset(preset: PresetConfig | null): MixGenParams {
    const enabled = resolveEnabledGenerationParameters(preset);
    const maxTokens = preset?.openai_max_tokens ?? 0;
    // 预设里 Max Tokens 是 0 = 自动，等于不发送
    if (maxTokens <= 0) enabled.delete("max_tokens");
    return {
        values: {
            temperature: preset?.temperature ?? 0.8,
            top_p: preset?.top_p ?? 1,
            top_k: preset?.top_k ?? 0,
            min_p: preset?.min_p ?? 0,
            top_a: preset?.top_a ?? 0,
            repetition_penalty: preset?.repetition_penalty ?? 1,
            frequency_penalty: preset?.frequency_penalty ?? 0,
            presence_penalty: preset?.presence_penalty ?? 0,
            max_tokens: maxTokens > 0 ? maxTokens : DEFAULT_MAX_TOKENS,
        },
        send: GENERATION_PARAMETER_KEYS.filter((key) => enabled.has(key)),
    };
}

/** 发出去的是不是一样：只比勾了发送的那几项 */
export function sameMixGenParams(a: MixGenParams, b: MixGenParams): boolean {
    return GENERATION_PARAMETER_KEYS.every((key) => {
        const on = a.send.includes(key);
        return on === b.send.includes(key) && (!on || a.values[key] === b.values[key]);
    });
}

type StoredGenParams = { on: boolean; params: MixGenParams | null };

export function loadMixGenParams(): StoredGenParams {
    if (typeof window === "undefined") return { on: false, params: null };
    try {
        const raw = JSON.parse(kvGet(GEN_PARAMS_KEY) || "null") as { on?: unknown; params?: { values?: Record<string, unknown>; send?: unknown } } | null;
        if (!raw?.params) return { on: false, params: null };
        const params = mixGenParamsFromPreset(null);
        for (const key of GENERATION_PARAMETER_KEYS) {
            const value = raw.params.values?.[key];
            if (typeof value === "number" && Number.isFinite(value)) params.values[key] = value;
        }
        if (Array.isArray(raw.params.send)) {
            const send = new Set(raw.params.send.filter(isGenerationParameterKey));
            params.send = GENERATION_PARAMETER_KEYS.filter((key) => send.has(key));
        }
        return { on: raw.on === true, params };
    } catch {
        return { on: false, params: null };
    }
}

/** 关掉时 params 也留着：再打开还是上次调的那一套；点「还原」存的是 params: null，再打开重新照抄外面的 */
export function saveMixGenParams(next: StoredGenParams): void {
    if (typeof window === "undefined") return;
    try {
        kvSet(GEN_PARAMS_KEY, JSON.stringify(next));
    } catch {
        // 写不进去就只在本次打开期间生效
    }
}

/** 发请求前套上去：开着就用独家特调这一套（返回的是副本，外面的预设不动），关着原样返回 */
export function applyMixGenParams(preset: PresetConfig | null): PresetConfig | null {
    const { on, params } = loadMixGenParams();
    if (!on || !params) return preset;
    const { values, send } = params;
    return {
        ...(preset ?? createPreset("独家特调")),
        temperature: values.temperature,
        top_p: values.top_p,
        top_k: values.top_k,
        min_p: values.min_p,
        top_a: values.top_a,
        repetition_penalty: values.repetition_penalty,
        frequency_penalty: values.frequency_penalty,
        presence_penalty: values.presence_penalty,
        openai_max_tokens: values.max_tokens,
        enabled_generation_parameters: [...send],
    };
}
