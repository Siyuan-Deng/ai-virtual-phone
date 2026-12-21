"use client";

// 日程、待办上的两个小标记：标记（红旗，邮箱里「已标记」那种燕尾旗）、
// 不让 TA 看到（闭眼）。编辑页顶栏、待办每一行、横幅、时间轴都用这一套。

import { useState, type ReactNode } from "react";
import { EyeOff, MoreHorizontal, Trash2 } from "lucide-react";
import type { CalendarTodo } from "@/lib/calendar-extras";

/** 燕尾旗：开着是实心，关着是空心描边；颜色跟 currentColor */
export function CalendarFlagIcon({ size = 12, filled = true, className }: { size?: number; filled?: boolean; className?: string }) {
    return (
        <svg
            viewBox="0 0 16 16"
            width={size}
            height={size}
            className={className ? `calendar-flag-icon ${className}` : "calendar-flag-icon"}
            aria-hidden="true"
        >
            <path d="M3.5 14.5V2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <path
                d="M3.5 2.5h9.3l-2.5 3.3 2.5 3.3H3.5"
                fill={filled ? "currentColor" : "none"}
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
                strokeLinecap="round"
            />
        </svg>
    );
}

/** 不让 TA 看到的小闭眼 */
export function CalendarHiddenIcon({ size = 12, className }: { size?: number; className?: string }) {
    return (
        <EyeOff
            size={size}
            strokeWidth={2}
            className={className ? `calendar-hidden-icon ${className}` : "calendar-hidden-icon"}
            aria-hidden="true"
        />
    );
}

/** 标题、文字后面跟着的小标记：标记了就一面红旗，不让 TA 看到就一只闭眼 */
export function CalendarItemMarks({ flagged, hidden, className, size = 10 }: { flagged?: boolean; hidden?: boolean; className?: string; size?: number }) {
    if (!flagged && !hidden) return null;
    return (
        <span className={className ? `calendar-item-marks ${className}` : "calendar-item-marks"}>
            {flagged ? <CalendarFlagIcon size={size} /> : null}
            {hidden ? <CalendarHiddenIcon size={size} /> : null}
        </span>
    );
}

/** 顶栏、待办行里的两颗开关按钮 */
export function CalendarMarkToggle({
    kind,
    on,
    size,
    onToggle,
}: {
    kind: "flag" | "hidden";
    on: boolean;
    size: number;
    onToggle: () => void;
}) {
    return (
        <button
            type="button"
            className="calendar-mark-toggle"
            data-kind={kind}
            aria-pressed={on}
            aria-label={kind === "flag" ? "标记" : "不让 TA 看到"}
            onClick={onToggle}
        >
            {kind === "flag" ? <CalendarFlagIcon size={size} filled={on} /> : <CalendarHiddenIcon size={size} />}
        </button>
    );
}

/** 待办输入框：开着的标记、不让 TA 看到在灰框右端显示（只看，不能点） */
export function TodoInputShell({ todo, children }: { todo: CalendarTodo; children: ReactNode }) {
    const flagged = todo.flagged === true && todo.bullet !== true;
    const hidden = todo.hiddenFromChar === true;
    const count = Number(flagged) + Number(hidden);
    return (
        <div className="calendar-todo-input" data-marks={count || undefined}>
            {children}
            <CalendarItemMarks flagged={flagged} hidden={hidden} size={13} />
        </div>
    );
}

/** 待办行最右边的「⋯」：标记、不让 TA 看到、删除。菜单的样子沿用日历右下角那个菜单 */
export function TodoMoreMenu({
    todo,
    buttonClassName,
    onChange,
    onDelete,
}: {
    todo: CalendarTodo;
    buttonClassName: string;
    onChange: (next: CalendarTodo) => void;
    onDelete: () => void;
}) {
    const [open, setOpen] = useState(false);
    const pick = (action: () => void) => {
        setOpen(false);
        action();
    };
    return (
        <span className="calendar-todo-more">
            <button
                type="button"
                className={`${buttonClassName} calendar-todo-more-button`}
                aria-label={todo.bullet ? "要点操作" : "待办操作"}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen((value) => !value)}
            >
                <MoreHorizontal size={17} strokeWidth={2.2} aria-hidden="true" />
            </button>
            {open ? (
                <>
                    <div className="calendar-todo-menu-backdrop" onClick={() => setOpen(false)} />
                    <div className="calendar-fab-menu calendar-todo-menu" role="menu">
                        {todo.bullet ? null : (
                            <button
                                type="button"
                                role="menuitemcheckbox"
                                aria-checked={todo.flagged === true}
                                className="calendar-fab-menu-item"
                                data-on={todo.flagged ? "true" : undefined}
                                onClick={() => pick(() => onChange({ ...todo, flagged: !todo.flagged }))}
                            >
                                <CalendarFlagIcon size={15} filled={false} />
                                <span>标记</span>
                                <i className="calendar-fab-menu-state">{todo.flagged ? "已开" : "已关"}</i>
                            </button>
                        )}
                        <button
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={todo.hiddenFromChar === true}
                            className="calendar-fab-menu-item"
                            data-on={todo.hiddenFromChar ? "true" : undefined}
                            onClick={() => pick(() => onChange({ ...todo, hiddenFromChar: !todo.hiddenFromChar }))}
                        >
                            <CalendarHiddenIcon size={15} />
                            <span>不让 TA 看到</span>
                            <i className="calendar-fab-menu-state">{todo.hiddenFromChar ? "已开" : "已关"}</i>
                        </button>
                        <button
                            type="button"
                            role="menuitem"
                            className="calendar-fab-menu-item caltool-menu-danger"
                            onClick={() => pick(onDelete)}
                        >
                            <Trash2 size={15} aria-hidden="true" />
                            <span>{todo.bullet ? "删除要点" : "删除待办"}</span>
                        </button>
                    </div>
                </>
            ) : null}
        </span>
    );
}
