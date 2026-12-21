"use client";

// 日详情顶部的横幅：全天日程、节假日、日程待办、备忘录里当天截止的待办。
// 分组、排序、文案逐条照搬「用户日历与备忘录增强」插件的 groupBannerEntries /
// bannerEntryText；外观沿用原生经期那一行（calendar-cycle-line）的版式。
// 标记了的日程和待办也进全天那一栏（同色铺底），圆点换成一面红旗。

import { useState, type CSSProperties } from "react";
import type { CalendarColorKey, CalendarScheduleItem } from "@/lib/calendar-types";
import type { CalendarConfig } from "@/lib/calendar-storage";
import { ChevronDown } from "lucide-react";
import { activeCalendarMemos, isCheckableCalendarTodo, normalizeCalendarTodos, type CalendarExtras, type CalendarTodoChange, type CalendarTodo } from "@/lib/calendar-extras";
import { DEFAULT_CHINA_HOLIDAY_COLOR, DEFAULT_ONTARIO_HOLIDAY_COLOR, holidaysForDate } from "@/lib/calendar-holidays";
import { pickScheduleColorKey } from "@/lib/calendar-utils";
import { TodoCountButton, TodoSquare, TodoStepChecks } from "./todo-progress";
import { CalendarFlagIcon, CalendarHiddenIcon } from "./item-marks";

/** 插件里同色横幅的排列顺序；hex 颜色排在这些之后 */
const BANNER_COLOR_ORDER: CalendarColorKey[] = ["blue", "green", "amber", "rose", "violet", "teal", "slate", "lilac"];

type BannerEntry =
    | {
        kind: "allDay";
        source: "event" | "holiday";
        key: string;
        title: string;
        location: string;
        /** 标记了的、有时间的日程：横幅里带上时段 */
        time?: string;
        item?: CalendarScheduleItem;
        color: string;
        createdAt: string;
        order: number;
        flagged?: boolean;
        hidden?: boolean;
    }
    | {
        kind: "todo";
        source: "event" | "memo";
        key: string;
        todo: CalendarTodo;
        item?: CalendarScheduleItem;
        eventTitle?: string;
        eventNote?: string;
        location?: string;
        startTime?: string;
        endTime?: string;
        allDay?: boolean;
        memoId?: string;
        memoTitle?: string;
        color: string;
        createdAt: string;
        order: number;
        flagged?: boolean;
        hidden?: boolean;
    };

type BannerGroup = { kind: "allDay" | "todo"; color: string; entries: BannerEntry[] };

function isHexColor(value: string): boolean {
    return /^#[0-9a-f]{3,8}$/i.test(value.trim());
}

function holidayColor(value: string, fallback: string): string {
    const color = String(value || "auto").trim();
    if (color === "auto") return fallback;
    if (isHexColor(color)) return color;
    if ((BANNER_COLOR_ORDER as string[]).includes(color)) return color;
    return fallback;
}

/** 备忘录待办的颜色：选了具体颜色就用它，「自动」按截止时间挑（没填时间按中午） */
export function memoColor(bannerColor: string, todo: CalendarTodo): string {
    if (bannerColor && bannerColor !== "auto" && (BANNER_COLOR_ORDER as string[]).includes(bannerColor)) return bannerColor;
    return pickScheduleColorKey(todo.dueTime || "12:00");
}

function oneLine(value: unknown): string {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function compareEntries(a: BannerEntry, b: BannerEntry): number {
    const aTime = String(a.createdAt || "");
    const bTime = String(b.createdAt || "");
    if (aTime && bTime && aTime !== bTime) return aTime.localeCompare(bTime);
    if (aTime && !bTime) return 1;
    if (!aTime && bTime) return -1;
    return a.order - b.order;
}

/**
 * items 可以是所有日子的日程：当天的照常出；标记了、截止在别的日子的待办也要从这里找。
 * todayIso：没填截止的备忘录待办标记了，就放在今天，勾掉为止。
 */
export function buildBannerGroups(
    date: string,
    items: CalendarScheduleItem[],
    extras: CalendarExtras,
    config: Pick<CalendarConfig, "chinaHolidays" | "ontarioHolidays" | "chinaHolidayColor" | "ontarioHolidayColor">,
    todayIso?: string,
): BannerGroup[] {
    const allDay: BannerEntry[] = [];
    const todos: BannerEntry[] = [];
    let order = 0;

    const seen = new Set<string>();
    for (const item of items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const details = extras.eventDetails[item.id];
        const color = item.colorKey || pickScheduleColorKey(item.startTime);
        // 要点（•）不出横幅，只有能勾的待办才出
        const itemTodos = normalizeCalendarTodos(details?.todos).filter(isCheckableCalendarTodo);
        const onDate = item.date === date;
        const flagged = details?.flagged === true;
        const eventHidden = details?.hiddenFromChar === true;
        // 全天日程有待办时，待办横幅已经带上了日程信息，不再重复出一条全天横幅；
        // 标记了的照样出一条
        if (onDate && (flagged || (details?.allDay === true && itemTodos.length === 0))) {
            allDay.push({
                kind: "allDay", source: "event", key: `event:${item.id}`,
                title: item.title, location: item.location, item, color,
                time: details?.allDay === true ? "" : [item.startTime, item.endTime].filter(Boolean).join("–"),
                createdAt: item.createdAt || "", order: order++, flagged, hidden: eventHidden,
            });
        }
        for (const todo of itemTodos) {
            // 标记了的待办按截止日期放，没填就跟日程那天；没标记的照旧跟日程那天
            const todoFlagged = todo.flagged === true;
            if ((todoFlagged ? todo.dueDate || item.date : item.date) !== date) continue;
            (todoFlagged ? allDay : todos).push({
                kind: "todo", source: "event", key: `event:${item.id}:${todo.id}`,
                todo, item, eventTitle: item.title, eventNote: details?.note, location: item.location,
                startTime: item.startTime, endTime: item.endTime, allDay: details?.allDay === true,
                color, createdAt: todo.createdAt || item.createdAt || details?.updatedAt || "", order: order++,
                flagged: todoFlagged, hidden: eventHidden || todo.hiddenFromChar === true,
            });
        }
    }

    for (const holiday of holidaysForDate(date, { china: config.chinaHolidays, ontario: config.ontarioHolidays })) {
        allDay.push({
            kind: "allDay", source: "holiday", key: `holiday:${holiday.id}`,
            title: holiday.title, location: "",
            color: holiday.region === "cn"
                ? holidayColor(config.chinaHolidayColor, DEFAULT_CHINA_HOLIDAY_COLOR)
                : holidayColor(config.ontarioHolidayColor, DEFAULT_ONTARIO_HOLIDAY_COLOR),
            createdAt: "", order: order++,
        });
    }

    let memoOrder = 0;
    for (const memo of activeCalendarMemos(extras.memos)) {
        for (const todo of normalizeCalendarTodos(memo.checklist).filter(isCheckableCalendarTodo)) {
            const todoFlagged = todo.flagged === true;
            // 标记了又没填截止：放在今天，勾掉为止
            const shownOn = todo.dueDate || (todoFlagged && !todo.done ? todayIso || "" : "");
            if (!shownOn || shownOn !== date) continue;
            (todoFlagged ? allDay : todos).push({
                kind: "todo", source: "memo", key: `memo:${memo.id}:${todo.id}`,
                todo, memoId: memo.id, memoTitle: memo.title || "无标题备忘录",
                color: memoColor(memo.bannerColor, todo),
                createdAt: todo.createdAt || memo.createdAt || memo.updatedAt || "",
                order: order + memoOrder++,
                flagged: todoFlagged, hidden: todo.hiddenFromChar === true,
            });
        }
    }

    const groups: BannerGroup[] = [];
    for (const [kind, entries] of [["allDay", allDay], ["todo", todos]] as const) {
        const byColor = new Map<string, BannerEntry[]>();
        for (const entry of entries) {
            const list = byColor.get(entry.color) || [];
            list.push(entry);
            byColor.set(entry.color, list);
        }
        const colors = [...byColor.keys()].sort((a, b) => {
            const aRank = BANNER_COLOR_ORDER.indexOf(a as CalendarColorKey);
            const bRank = BANNER_COLOR_ORDER.indexOf(b as CalendarColorKey);
            return (aRank < 0 ? 999 : aRank) - (bRank < 0 ? 999 : bRank) || a.localeCompare(b);
        });
        for (const color of colors) {
            groups.push({ kind, color, entries: (byColor.get(color) || []).sort(compareEntries) });
        }
    }
    return groups;
}

/** 横幅上那一句：全天「标题 · 地点」（标记了的带时段）；待办「待办 · 日程 · 时段 · 地点 · 备注」，重复的去掉 */
export function bannerEntryText(entry: BannerEntry): string {
    return bannerEntryParts(entry).join(" · ");
}

function bannerEntryParts(entry: BannerEntry): string[] {
    if (entry.kind === "allDay") {
        return [oneLine(entry.title) || "未命名事项", oneLine(entry.time), oneLine(entry.location)].filter(Boolean);
    }
    const parts: string[] = [entry.todo.text];
    if (entry.source === "memo") {
        if (entry.memoTitle && entry.memoTitle !== entry.todo.text) parts.push(entry.memoTitle);
        // 标记了、没填截止、挂在今天的：不说「今天截止」
        parts.push(entry.todo.dueTime ? `截止 ${entry.todo.dueTime}` : entry.todo.dueDate ? "今天截止" : "");
    } else {
        parts.push(
            entry.eventTitle || "",
            entry.allDay ? "" : [entry.startTime, entry.endTime].filter(Boolean).join("–"),
            entry.location || "",
            entry.eventNote || "",
        );
    }
    return parts
        .map((part) => oneLine(part))
        .filter((part, index, all) => part && all.indexOf(part) === index);
}

export function CalendarScheduleBanners({
    groups,
    onOpenItem,
    onToggleEventTodo,
    onToggleMemoTodo,
    onChangeEventTodo,
    onChangeMemoTodo,
}: {
    groups: BannerGroup[];
    onOpenItem: (item: CalendarScheduleItem) => void;
    onToggleEventTodo: (itemId: string, todoId: string, done: boolean) => void;
    onToggleMemoTodo: (memoId: string, todoId: string, done: boolean) => void;
    onChangeEventTodo: (itemId: string, todoId: string, change: CalendarTodoChange) => void;
    onChangeMemoTodo: (memoId: string, todoId: string, change: CalendarTodoChange) => void;
}) {
    const [openSteps, setOpenSteps] = useState<ReadonlySet<string>>(new Set());
    if (groups.length === 0) return null;
    return (
        <>
            {groups.map((group) => {
                const hex = isHexColor(group.color);
                // 色键交给原生的 [data-color] 规则；节假日默认是 hex，直接写变量
                const style = hex
                    ? ({
                        "--ev-fg": group.color,
                        "--ev-bg": `color-mix(in srgb, ${group.color} 14%, var(--c-calendar-surface))`,
                    } as CSSProperties)
                    : undefined;
                return (
                    <div
                        key={`${group.kind}:${group.color}`}
                        className={`calendar-cycle-line calendar-banner-line calendar-banner-line--${group.kind === "allDay" ? "all-day" : "todo"}`}
                        data-color={hex ? undefined : group.color}
                        style={style}
                    >
                        <div className="calendar-banner-items">
                            {group.entries.map((entry) => {
                                const done = entry.kind === "todo" && entry.todo.done;
                                const linkedItem = entry.source === "event" ? entry.item : undefined;
                                const [head = "", ...rest] = bannerEntryParts(entry);
                                const todo = entry.kind === "todo" ? entry.todo : null;
                                const stepsOpen = openSteps.has(entry.key);
                                const changeTodo = (change: CalendarTodoChange) => {
                                    if (!todo) return;
                                    if (entry.source === "memo" && entry.memoId) onChangeMemoTodo(entry.memoId, todo.id, change);
                                    else if (entry.item) onChangeEventTodo(entry.item.id, todo.id, change);
                                };
                                // 不让 TA 看到的：第一段后面一只小闭眼
                                const body = (
                                    <>
                                        {entry.flagged
                                            ? <CalendarFlagIcon size={11} className="calendar-banner-flag" />
                                            : <i className="calendar-event-dot calendar-banner-dot" aria-hidden="true" />}
                                        <span className="calendar-banner-copy">
                                            {head}
                                            {entry.hidden ? <CalendarHiddenIcon size={11} className="calendar-banner-hidden" /> : null}
                                            {rest.length ? ` · ${rest.join(" · ")}` : ""}
                                        </span>
                                    </>
                                );
                                return (
                                    <div
                                        key={entry.key}
                                        className={`calendar-banner-item${done ? " is-done" : ""}${linkedItem ? " is-event-link" : ""}`}
                                        data-flagged={entry.flagged ? "true" : undefined}
                                        data-steps={todo?.steps ? "true" : undefined}
                                        role={linkedItem ? "button" : undefined}
                                        tabIndex={linkedItem ? 0 : undefined}
                                        aria-label={linkedItem ? `编辑日程：${oneLine(linkedItem.title) || "未命名事项"}` : undefined}
                                        onClick={linkedItem ? () => onOpenItem(linkedItem) : undefined}
                                        onKeyDown={linkedItem ? (event) => {
                                            if (event.key !== "Enter" && event.key !== " ") return;
                                            event.preventDefault();
                                            onOpenItem(linkedItem);
                                        } : undefined}
                                    >
                                        {body}
                                        {todo?.target ? (
                                            <TodoCountButton todo={todo} onChange={changeTodo} />
                                        ) : todo?.steps ? (
                                            <button
                                                type="button"
                                                className="calendar-todo-expand"
                                                aria-expanded={stepsOpen}
                                                aria-label={`${stepsOpen ? "收起" : "展开"}${todo.text}的步骤`}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    setOpenSteps((current) => {
                                                        const next = new Set(current);
                                                        if (!next.delete(entry.key)) next.add(entry.key);
                                                        return next;
                                                    });
                                                }}
                                            >
                                                <ChevronDown size={12} strokeWidth={2.5} aria-hidden="true" />
                                                <TodoSquare todo={todo} />
                                            </button>
                                        ) : entry.kind === "todo" ? (
                                            <input
                                                type="checkbox"
                                                checked={entry.todo.done}
                                                aria-label={`${entry.todo.text}标为${entry.todo.done ? "未完成" : "已完成"}`}
                                                onClick={(event) => event.stopPropagation()}
                                                onChange={(event) => {
                                                    event.stopPropagation();
                                                    if (entry.source === "memo" && entry.memoId) {
                                                        onToggleMemoTodo(entry.memoId, entry.todo.id, event.target.checked);
                                                    } else if (entry.item) {
                                                        onToggleEventTodo(entry.item.id, entry.todo.id, event.target.checked);
                                                    }
                                                }}
                                            />
                                        ) : (
                                            <span className="calendar-banner-spacer" aria-hidden="true" />
                                        )}
                                        {todo?.steps && stepsOpen ? <TodoStepChecks todo={todo} onChange={changeTodo} className="calendar-banner-steps" /> : null}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                );
            })}
        </>
    );
}
