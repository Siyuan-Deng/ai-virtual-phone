/**
 * 独家特调从 Float 自己的库里拿东西：
 * - 世界书条目 → 基底 / 风味 / 杯型 / 苦精的正文、小票的输出契约。可以选跟着世界书更新（存一个关联），
 *   也可以只复制一份。
 * - 正则条目 → 滤网规则。复制过来就是滤网自己的，不跟原来的正则走。
 */
import { loadWorldBooks } from "@/lib/settings-storage";
import type { RegexRule, WorldBookConfig, WorldBookEntry } from "@/lib/settings-types";
import type { MixFilterRule, MixMaterial, MixMaterialKind, MixWorldbookLink } from "./types";

/** 能从世界书拿内容的种类 */
export const MIX_WORLDBOOK_KINDS: MixMaterialKind[] = ["base", "flavor", "glass", "strength", "ticket"];

export function mixWorldbookEntryTitle(entry: WorldBookEntry): string {
    return entry.comment?.trim() || entry.key?.trim() || "未命名条目";
}

/** 挑中的几条按世界书里的顺序拼起来，条目之间空一行 */
export function joinWorldbookEntries(book: WorldBookConfig, uids: string[]): { text: string; found: number } {
    const wanted = new Set(uids);
    const entries = book.entries.filter((entry) => wanted.has(entry.uid));
    return {
        text: entries.map((entry) => (entry.content ?? "").trim()).filter(Boolean).join("\n\n"),
        found: entries.length,
    };
}

export type MixWorldbookLinkState = {
    /** 现在世界书里拼出来的；书没了或一条都找不到是 null（用存着的那份） */
    text: string | null;
    /** 书还在的话，现在叫什么 */
    bookName: string;
    /** 挑的条目里已经被删掉的条数 */
    missing: number;
    bookGone: boolean;
};

export function readMixWorldbookLink(link: MixWorldbookLink, books: WorldBookConfig[] = loadWorldBooks()): MixWorldbookLinkState {
    const book = books.find((item) => item.id === link.bookId);
    if (!book) return { text: null, bookName: link.bookName, missing: link.entryUids.length, bookGone: true };
    const { text, found } = joinWorldbookEntries(book, link.entryUids);
    return {
        text: found ? text : null,
        bookName: book.name,
        missing: link.entryUids.length - found,
        bookGone: false,
    };
}

function linkOf(material: MixMaterial): MixWorldbookLink | undefined {
    return "worldbookLink" in material ? material.worldbookLink : undefined;
}

export function hasMixWorldbookLink(material: MixMaterial): boolean {
    return Boolean(linkOf(material));
}

/** 跟着世界书更新的材料：正文（小票是契约）换成世界书里现在的；没关联、书没了就原样返回 */
export function withLiveWorldbook<T extends MixMaterial>(material: T, books?: WorldBookConfig[]): T {
    const link = linkOf(material);
    if (!link) return material;
    const { text } = readMixWorldbookLink(link, books);
    if (text === null) return material;
    if (material.kind === "ticket") return text === material.contract ? material : { ...material, contract: text };
    if ("content" in material) return text === material.content ? material : { ...material, content: text };
    return material;
}

/** 上架、导出、从文件导入：关联只对本机这几本世界书有意义，剥掉，留下当时拼好的正文 */
export function stripMixWorldbookLink<T extends MixMaterial>(material: T): T {
    if (!linkOf(material)) return material;
    const { worldbookLink: _link, ...rest } = material as T & { worldbookLink?: MixWorldbookLink };
    return rest as T;
}

// ── 正则 → 滤网 ──

/** Float 正则的 `/pattern/flags` 拆成滤网的查找 + 标志；不是这种写法的整串当查找 */
function splitRegexLiteral(input: string): { find: string; flags: string } {
    const match = input.match(/^\/([\s\S]+)\/([a-z]*)$/i);
    if (!match) return { find: input, flags: "" };
    return { find: match[1], flags: match[2] };
}

/** 一条 Float 正则在滤网里是哪种：只改显示的 = 仅显示，其余（会改消息本身的）= 进上下文 */
export function mixFilterModeOfRegex(rule: RegexRule): MixFilterRule["mode"] {
    return rule.markdownOnly ? "display" : "context";
}

export function mixFilterRuleFromRegex(rule: RegexRule): MixFilterRule {
    const { find, flags: rawFlags } = splitRegexLiteral(rule.findRegex ?? "");
    let flags = [...new Set(rawFlags.split(""))].filter((f) => "imsu".includes(f)).join("");
    if (flags) {
        try { new RegExp(find, `g${flags}`); } catch { flags = ""; }
    }
    // {{match}} 和 $0 在 Float 的正则里都是整段匹配，JS 的替换串里写 $&
    const replace = (rule.replaceString ?? "").replace(/\{\{match\}\}/gi, "$$&").replace(/\$0(?!\d)/g, "$$&");
    return { find, replace, mode: mixFilterModeOfRegex(rule), ...(flags ? { flags } : {}) };
}
