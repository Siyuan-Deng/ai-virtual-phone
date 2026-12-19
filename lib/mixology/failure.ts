/**
 * 生成失败时那一行小字：把接口吐回来的原文翻成一句人话。
 * 原文（常常是一整段英文 JSON）不丢，点「看报错」才展开；这里只挑状态码和一个能看懂的原因。
 */
export interface MixFailureInfo {
    /** HTTP 状态码，认不出来就是空串 */
    code: string;
    /** 一句话原因，十个字上下 */
    reason: string;
}

/** cut：写到一半断掉（写出来的已经存下了），连不上就说成「连接断了」 */
export function describeMixFailure(raw: string, cut = false): MixFailureInfo {
    const text = String(raw ?? "");
    const lower = text.toLowerCase();
    const code = text.match(/\bError (\d{3})\b/)?.[1] ?? "";
    const has = (...keys: string[]) => keys.some((key) => lower.includes(key));

    let reason = "";
    if (text.includes("超时") || has("timeout", "timed out")) reason = "等太久，超时了";
    else if (has("network error", "failed to fetch", "load failed", "network connection was lost")) reason = cut ? "连接断了" : "连不上 API";
    else if (text.includes("还没有配置 API")) reason = "还没选 API";
    else if (has("empty content") || text.includes("没有给出内容") || text.includes("没有解析到")) {
        reason = has("blockreason", "safety", "content_filter") ? "回复被拦下了" : "模型没给内容";
    } else if (code === "402" || has("insufficient_quota", "insufficient balance", "quota") || /余额|额度/.test(text)) reason = "余额或额度不够";
    else if (has("context length", "context_length", "maximum context", "too many tokens", "token limit") || /上下文.*(长|超)/.test(text)) reason = "上下文太长";
    else if (code === "529" || has("overloaded", "capacity") || /饱和|负载|繁忙/.test(text)) reason = "上游太忙";
    else if (code === "429" || has("rate limit")) reason = "请求太频繁";
    else if (code === "401") reason = "API key 不对或过期了";
    else if (code === "403") reason = "没有权限";
    else if (code === "404") reason = "模型名或地址不对";
    else if (code === "413") reason = "内容太长";
    else if (code === "400") reason = "请求被拒了";
    else if (/^5\d\d$/.test(code)) reason = "上游服务出错";

    if (!reason) {
        // 认不出来的：报错本身多半是中文短句（引擎自己抛的），取第一行，太长截断
        const first = text.split("\n")[0].trim();
        reason = first.length > 24 ? `${first.slice(0, 24)}…` : first || "出错了";
    }
    return { code, reason };
}
