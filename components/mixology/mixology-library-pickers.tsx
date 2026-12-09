"use client";

/**
 * 从 Float 自己的库里挑东西进独家特调：
 * - 世界书：先挑一本，再勾条目；可以选跟着世界书更新
 * - 正则：先挑一组，再勾条目；复制过来就是滤网自己的
 * 只管挑，挑完交给编辑器去填。弹层由编辑器的 inOverlay 挂到应用根上。
 */
import { useMemo, useState, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import { loadRegexes, loadWorldBooks } from "@/lib/settings-storage";
import type { RegexConfig, RegexRule, WorldBookConfig } from "@/lib/settings-types";
import type { MixWorldbookLink } from "@/lib/mixology/types";
import { joinWorldbookEntries, mixFilterModeOfRegex, mixWorldbookEntryTitle } from "@/lib/mixology/library-import";

function snippet(text: string, max = 70): string {
    const flat = (text ?? "").replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function CheckBox({ on }: { on: boolean }) {
    return (
        <span className="mix-lib-check" data-on={on ? "true" : undefined} aria-hidden="true">
            {on ? <Check size={13} strokeWidth={3} /> : null}
        </span>
    );
}

function SheetShell({
    title,
    onBack,
    onClose,
    children,
    foot,
}: {
    title: string;
    onBack?: () => void;
    onClose: () => void;
    children: ReactNode;
    foot?: ReactNode;
}) {
    return (
        <div className="mix-sheet-mask" onClick={onClose}>
            <div className="mix-sheet mix-lib-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="mix-sheet-head">
                    {onBack ? (
                        <button type="button" className="mix-icon-btn" onClick={onBack} aria-label="返回"><ChevronLeft size={18} /></button>
                    ) : null}
                    <div className="mix-sheet-title">{title}</div>
                    <button type="button" className="mix-icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
                </div>
                <div className="mix-sheet-body">{children}</div>
                {foot ? <div className="mix-lib-foot">{foot}</div> : null}
            </div>
        </div>
    );
}

/** 一组可勾选的条目上面那一行：已选几条 + 全选 / 全不选 */
function SelectAllBar({ total, selected, onAll, onNone }: { total: number; selected: number; onAll: () => void; onNone: () => void }) {
    const all = total > 0 && selected === total;
    return (
        <div className="mix-lib-allbar">
            <span>已选 {selected} / {total} 条</span>
            <button type="button" className="mix-dock-chip" onClick={all ? onNone : onAll} disabled={!total}>
                {all ? "全不选" : "全选"}
            </button>
        </div>
    );
}

export type MixWorldbookPick = {
    book: WorldBookConfig;
    uids: string[];
    text: string;
    /** 只挑了一条就用条目名，否则用书名：名称还空着时拿来填 */
    title: string;
    follow: boolean;
};

export function MixWorldbookPicker({
    initial,
    onImport,
    onClose,
}: {
    /** 重新挑条目：从原来那本、原来勾的那几条开始 */
    initial?: MixWorldbookLink | null;
    onImport: (pick: MixWorldbookPick) => void;
    onClose: () => void;
}) {
    const books = useMemo(() => loadWorldBooks(), []);
    const [bookId, setBookId] = useState<string | null>(() => (initial && books.some((b) => b.id === initial.bookId) ? initial.bookId : null));
    const [selected, setSelected] = useState<Set<string>>(() => new Set(initial?.entryUids ?? []));
    const [follow, setFollow] = useState(true);
    const book = bookId ? books.find((b) => b.id === bookId) ?? null : null;

    if (!book) {
        return (
            <SheetShell title="从世界书导入" onClose={onClose}>
                <div className="mix-struct-note">先挑一本世界书，再勾要用的条目。可以选跟着世界书更新，也可以只复制一份。外面停用的条目挑进来照样会用。</div>
                {books.length === 0 ? (
                    <div className="mix-empty">设置里还没有世界书。</div>
                ) : (
                    <div className="mix-identity-list">
                        {books.map((item) => (
                            <button
                                type="button"
                                className="mix-identity-row"
                                key={item.id}
                                onClick={() => { setBookId(item.id); if (item.id !== initial?.bookId) setSelected(new Set()); }}
                            >
                                <span className="mix-identity-text mix-lib-grow">
                                    <b>{item.name || "未命名世界书"}</b>
                                    <small>{item.entries.length} 条{item.description?.trim() ? ` · ${snippet(item.description, 40)}` : ""}</small>
                                </span>
                                <ChevronRight size={16} className="mix-lib-chev" />
                            </button>
                        ))}
                    </div>
                )}
            </SheetShell>
        );
    }

    const toggle = (uid: string) => setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(uid)) next.delete(uid);
        else next.add(uid);
        return next;
    });
    const uids = book.entries.filter((entry) => selected.has(entry.uid)).map((entry) => entry.uid);
    const submit = () => {
        if (!uids.length) return;
        const { text } = joinWorldbookEntries(book, uids);
        const only = uids.length === 1 ? book.entries.find((entry) => entry.uid === uids[0]) : undefined;
        onImport({ book, uids, text, title: only ? mixWorldbookEntryTitle(only) : book.name, follow });
    };

    return (
        <SheetShell
            title={book.name || "未命名世界书"}
            onBack={() => setBookId(null)}
            onClose={onClose}
            foot={(
                <>
                    <div className="mix-lib-follow">
                        <span className="mix-identity-text mix-lib-grow">
                            <b>跟着世界书更新</b>
                            <small>{follow ? "世界书里改了，这里跟着变；这里不能直接改" : "只复制一份，之后在这里随便改"}</small>
                        </span>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={follow}
                            aria-label="跟着世界书更新"
                            className="mix-switch"
                            data-on={follow ? "true" : undefined}
                            onClick={() => setFollow((value) => !value)}
                        >
                            <span />
                        </button>
                    </div>
                    <button type="button" className="mix-brew-btn" disabled={!uids.length} onClick={submit}>
                        {uids.length ? `导入 ${uids.length} 条` : "先勾要用的条目"}
                    </button>
                </>
            )}
        >
            <SelectAllBar
                total={book.entries.length}
                selected={uids.length}
                onAll={() => setSelected(new Set(book.entries.map((entry) => entry.uid)))}
                onNone={() => setSelected(new Set())}
            />
            {book.entries.length === 0 ? (
                <div className="mix-empty">这本世界书还没有条目。</div>
            ) : (
                <div className="mix-identity-list">
                    {book.entries.map((entry) => {
                        const on = selected.has(entry.uid);
                        return (
                            <button type="button" className="mix-identity-row mix-lib-row" data-on={on ? "true" : undefined} key={entry.uid} onClick={() => toggle(entry.uid)}>
                                <CheckBox on={on} />
                                <span className="mix-identity-text mix-lib-grow">
                                    <b>
                                        {mixWorldbookEntryTitle(entry)}
                                        {entry.disable ? <i className="mix-lib-tag">外面已停用</i> : null}
                                    </b>
                                    <small>{snippet(entry.content) || "（没有内容）"}</small>
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}
        </SheetShell>
    );
}

export type MixRegexPick = { group: RegexConfig; rules: RegexRule[] };

export function MixRegexPicker({ onImport, onClose }: { onImport: (pick: MixRegexPick) => void; onClose: () => void }) {
    const groups = useMemo(() => loadRegexes(), []);
    const [groupId, setGroupId] = useState<string | null>(null);
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const group = groupId ? groups.find((g) => g.id === groupId) ?? null : null;

    if (!group) {
        return (
            <SheetShell title="从正则导入" onClose={onClose}>
                <div className="mix-struct-note">先挑一组正则，再勾要用的条目。复制过来就是这个滤网自己的，原来的正则再改也不会跟着变。外面停用的条目挑进来照样生效。</div>
                {groups.length === 0 ? (
                    <div className="mix-empty">设置里还没有正则。</div>
                ) : (
                    <div className="mix-identity-list">
                        {groups.map((item) => (
                            <button type="button" className="mix-identity-row" key={item.id} onClick={() => { setGroupId(item.id); setSelected(new Set()); }}>
                                <span className="mix-identity-text mix-lib-grow">
                                    <b>{item.name || "未命名正则"}</b>
                                    <small>{item.rules.length} 条{item.description?.trim() ? ` · ${snippet(item.description, 40)}` : ""}</small>
                                </span>
                                <ChevronRight size={16} className="mix-lib-chev" />
                            </button>
                        ))}
                    </div>
                )}
            </SheetShell>
        );
    }

    const toggle = (id: string) => setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    });
    const picked = group.rules.filter((rule) => selected.has(rule.id));

    return (
        <SheetShell
            title={group.name || "未命名正则"}
            onBack={() => setGroupId(null)}
            onClose={onClose}
            foot={(
                <button type="button" className="mix-brew-btn" disabled={!picked.length} onClick={() => picked.length && onImport({ group, rules: picked })}>
                    {picked.length ? `加入 ${picked.length} 条` : "先勾要用的条目"}
                </button>
            )}
        >
            <SelectAllBar
                total={group.rules.length}
                selected={picked.length}
                onAll={() => setSelected(new Set(group.rules.map((rule) => rule.id)))}
                onNone={() => setSelected(new Set())}
            />
            {group.rules.length === 0 ? (
                <div className="mix-empty">这组正则还没有条目。</div>
            ) : (
                <div className="mix-identity-list">
                    {group.rules.map((rule) => {
                        const on = selected.has(rule.id);
                        const mode = mixFilterModeOfRegex(rule);
                        return (
                            <button type="button" className="mix-identity-row mix-lib-row" data-on={on ? "true" : undefined} key={rule.id} onClick={() => toggle(rule.id)}>
                                <CheckBox on={on} />
                                <span className="mix-identity-text mix-lib-grow">
                                    <b>
                                        {rule.scriptName?.trim() || "未命名条目"}
                                        {rule.disabled ? <i className="mix-lib-tag">外面已停用</i> : null}
                                    </b>
                                    <small className="mix-lib-code">{snippet(rule.findRegex, 60) || "（查找是空的）"}</small>
                                    <span className="mix-lib-tags">
                                        <i className="mix-lib-tag" data-mode={mode}>{mode === "display" ? "仅显示" : "进上下文"}</i>
                                        {rule.placement?.includes(2) ? null : <i className="mix-lib-tag">原来不改 AI 回复</i>}
                                    </span>
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}
        </SheetShell>
    );
}
