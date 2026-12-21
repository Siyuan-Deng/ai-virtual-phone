"use client";

import { Check, ChevronLeft, Trash2 } from "lucide-react";
import { Input } from "../ui/form";
import type { CalendarColorKey } from "@/lib/calendar-types";
import type { CalendarRecurrenceFrequency, CalendarTodo } from "@/lib/calendar-extras";
import { CALENDAR_COLOR_KEYS, pickScheduleColorKey } from "@/lib/calendar-utils";
import { addDaysIso } from "@/lib/calendar-recurrence";
import { TodoAddButtons, TodoLead, TodoProgressFields, isProgressTodo } from "./todo-progress";
import { CalendarMarkToggle, TodoInputShell, TodoMoreMenu } from "./item-marks";

export type CalendarRepeatFrequency = "none" | CalendarRecurrenceFrequency;

export type CalendarEventDraft = {
  id?: string;
  date: string;
  /** 结束日期（含当天）；留空视为单天。跨多天时保存会按天生成日程。
   *  选了重复时这一格是「重复结束日期」 */
  endDate?: string;
  startTime: string;
  endTime: string;
  location: string;
  title: string;
  emoji: string;
  colorKey?: CalendarColorKey;
  /** 全天：不占具体时段。起止时间仍然保留着（排序、提醒都要用），只是不展示 */
  allDay?: boolean;
  /** 标记：有具体时段的日程也在那天顶部的横幅里出一条 */
  flagged?: boolean;
  /** 不让 TA 看到：角色那边完全看不到这条日程 */
  hiddenFromChar?: boolean;
  note?: string;
  todos?: CalendarTodo[];
  frequency?: CalendarRepeatFrequency;
  /** 每周重复：0=周日 … 6=周六 */
  weekdays?: number[];
  /** 每月重复的几号（输入框里的字） */
  monthDay?: string;
  monthLastDay?: boolean;
  /** 重复到永远 */
  forever?: boolean;
  /** 属于哪个重复系列。有值时重复规则锁住不能改，和插件一样 */
  seriesId?: string | null;
  /** 切到重复之前的结束日期，切回「不重复」时还原 */
  normalEndDate?: string;
  /** 打开「最后一天」之前填的几号，关掉时还原 */
  rememberedMonthDay?: string;
};

function weekdayOf(iso: string): number {
  const date = new Date(`${iso}T00:00:00`);
  return Number.isNaN(date.getTime()) ? new Date().getDay() : date.getDay();
}

/** "HH:MM" → 当天第几分钟；不是合法时间返回 null */
function minutesOf(time: string): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(time || "");
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

function timeOf(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** 两个日期差几天（b - a） */
function daysBetween(a: string, b: string): number | null {
  const start = new Date(`${a}T00:00:00`);
  const end = new Date(`${b}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  // 夏令时那天不是整 24 小时，四舍五入成整天
  return Math.round((end.getTime() - start.getTime()) / 86400000);
}

function dayOfMonth(iso: string): string {
  const date = new Date(`${iso}T00:00:00`);
  return String(Number.isNaN(date.getTime()) ? 1 : date.getDate());
}

const EMOJI_PRESETS = [
  "📌", "💼", "📚", "💻", "🏃", "🏋️", "🍽️", "☕", "🎬",
  "🎮", "🎵", "🛒", "🛍️", "✈️", "🏥", "📞", "💤", "❤️",
  "🎂", "🎨", "🧹", "🐾",
];

const COLOR_LABELS: Record<CalendarColorKey, string> = {
  blue: "蓝",
  green: "绿",
  amber: "橙",
  rose: "粉",
  violet: "紫",
  teal: "青",
  slate: "灰",
  lilac: "丁香",
};

const REPEAT_OPTIONS: Array<[CalendarRepeatFrequency, string]> = [
  ["none", "不重复"],
  ["daily", "每天"],
  ["weekly", "每周"],
  ["monthly", "每月"],
  ["yearly", "每年"],
];

/** 每周重复日的按钮顺序：周一在前、周日在后 */
const WEEKDAY_CHIPS: Array<[number, string]> = [[1, "一"], [2, "二"], [3, "三"], [4, "四"], [5, "五"], [6, "六"], [0, "日"]];

export function CalendarEventEditModal({
  draft,
  withUserExtras,
  onChange,
  onSave,
  onDelete,
  onClose,
}: {
  draft: CalendarEventDraft;
  /** 自己的日历才有：全天 / 永远 / 重复 / 备注 / 待办（插件当年也只增强了「我」的日历），
   *  角色日历保持宿主原来的样子 */
  withUserExtras: boolean;
  onChange: (next: CalendarEventDraft) => void;
  onSave: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const frequency = draft.frequency ?? "none";
  const repeating = frequency !== "none";
  /** 已经是重复系列里的一次：重复方式、每周几、每月几号、永远都不能再改 */
  const locked = Boolean(draft.seriesId);
  const endDate = draft.endDate || draft.date;
  const weekdays = draft.weekdays ?? [weekdayOf(draft.date)];
  const endDateUnavailable = repeating && draft.forever === true;

  /** 切换重复方式：照插件 syncRecurrenceUi(true) 的规则调整结束日期 */
  const changeFrequency = (next: CalendarRepeatFrequency) => {
    const active = next !== "none";
    let nextEnd = endDate;
    let normalEndDate = draft.normalEndDate;
    if (frequency === "none" && active && !locked) {
      // 第一次切到重复：记下原来的结束日期；结束日期不晚于开始日期就默认往后 30 天
      normalEndDate = endDate || draft.date;
      if (nextEnd <= draft.date) nextEnd = addDaysIso(draft.date, 30);
    } else if (frequency !== "none" && !active && !locked) {
      nextEnd = normalEndDate || draft.date;
    } else if (active && nextEnd < draft.date) {
      nextEnd = addDaysIso(draft.date, 30);
    }
    const nextWeekdays = next === "weekly" && weekdays.length === 0 ? [weekdayOf(draft.date)] : weekdays;
    onChange({ ...draft, frequency: next, endDate: nextEnd, normalEndDate, weekdays: nextWeekdays });
  };

  const changeStartDate = (nextDate: string) => {
    let nextEnd = endDate;
    if (repeating) {
      if (nextEnd < nextDate) nextEnd = addDaysIso(nextDate, 30);
    } else {
      // 结束日期跟着挪同样的天数，跨几天还是跨几天
      const shift = nextDate ? daysBetween(draft.date, nextDate) : null;
      const span = daysBetween(draft.date, endDate);
      nextEnd = shift !== null && span !== null && span >= 0 ? addDaysIso(endDate, shift) : nextDate;
    }
    const nextWeekdays = frequency === "weekly" && weekdays.length === 0 ? [weekdayOf(nextDate)] : weekdays;
    onChange({ ...draft, date: nextDate, endDate: nextEnd, weekdays: nextWeekdays });
  };

  /** 改开始时间：结束时间按原来的时长一起挪（9:00–10:00 把开始改成 10:00，结束就是 11:00） */
  const changeStartTime = (nextTime: string) => {
    const prevStart = minutesOf(draft.startTime);
    const prevEnd = minutesOf(draft.endTime);
    const nextStart = minutesOf(nextTime);
    if (prevStart === null || prevEnd === null || nextStart === null) {
      onChange({ ...draft, startTime: nextTime });
      return;
    }
    const dayGap = daysBetween(draft.date, endDate) ?? 0;
    // 一整段（当天，或者跨夜到后面某天）：结束跟着整体挪，挪过零点就到第二天
    const oneSpan = !repeating && (dayGap === 0 || (dayGap > 0 && prevEnd <= prevStart));
    if (oneSpan) {
      const length = dayGap * 1440 + prevEnd - prevStart;
      if (length <= 0) {
        onChange({ ...draft, startTime: nextTime });
        return;
      }
      const endAt = nextStart + length;
      onChange({
        ...draft,
        startTime: nextTime,
        endTime: timeOf(endAt % 1440),
        endDate: addDaysIso(draft.date, Math.floor(endAt / 1440)),
      });
      return;
    }
    // 每天同一段时间（多天、重复）：结束时间跟着挪，不过零点
    if (prevEnd <= prevStart) {
      onChange({ ...draft, startTime: nextTime });
      return;
    }
    onChange({ ...draft, startTime: nextTime, endTime: timeOf(Math.min(prevEnd + nextStart - prevStart, 23 * 60 + 59)) });
  };

  const toggleWeekday = (day: number) => {
    const set = new Set(weekdays);
    if (set.has(day)) set.delete(day);
    else set.add(day);
    onChange({ ...draft, weekdays: Array.from(set) });
  };

  const toggleMonthLastDay = () => {
    if (locked) return;
    if (draft.monthLastDay) {
      onChange({ ...draft, monthLastDay: false, monthDay: draft.rememberedMonthDay || dayOfMonth(draft.date) });
    } else {
      onChange({ ...draft, monthLastDay: true, rememberedMonthDay: draft.monthDay || draft.rememberedMonthDay, monthDay: "" });
    }
  };

  return (
    <div className="modal-overlay calendar-edit-modal-overlay" onClick={onClose}>
      <div className="calendar-edit-modal" data-ui="calendar-edit-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header" data-ui="modal-header" data-marks={withUserExtras ? "true" : undefined}>
          <button onClick={onClose} className="modal-header-btn modal-header-btn-muted" aria-label="返回">
            <ChevronLeft size={18} />
          </button>
          <span className="modal-header-title">{draft.id ? "编辑日程" : "新增日程"}</span>
          {withUserExtras ? (
            <div className="calendar-edit-header-actions">
              <CalendarMarkToggle
                kind="flag"
                on={draft.flagged === true}
                size={17}
                onToggle={() => onChange({ ...draft, flagged: !draft.flagged })}
              />
              <CalendarMarkToggle
                kind="hidden"
                on={draft.hiddenFromChar === true}
                size={17}
                onToggle={() => onChange({ ...draft, hiddenFromChar: !draft.hiddenFromChar })}
              />
              <button onClick={onSave} className="modal-header-btn modal-header-btn-action" aria-label="保存">
                <Check size={18} />
              </button>
            </div>
          ) : (
            <button onClick={onSave} className="modal-header-btn modal-header-btn-action" aria-label="保存">
              <Check size={18} />
            </button>
          )}
        </div>

        <div className="modal-body hide-scrollbar flex flex-col gap-3 pb-10" data-ui="modal-body">
          {withUserExtras ? (
            <>
              <div className="calendar-dt-row">
                <div className="flex flex-col gap-1">
                  <label className="menu-desc ml-1">开始日期</label>
                  <Input
                    type="date"
                    value={draft.date}
                    onChange={e => changeStartDate(e.target.value)}
                  />
                </div>
                <div className={`flex flex-col gap-1${draft.allDay ? " calendar-field-unavailable" : ""}`}>
                  <label className="menu-desc ml-1">开始时间</label>
                  <Input
                    type="time"
                    value={draft.startTime}
                    disabled={draft.allDay === true}
                    onChange={e => changeStartTime(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="calendar-dt-toggle"
                  data-active={draft.allDay ? "true" : undefined}
                  onClick={() => onChange({ ...draft, allDay: !draft.allDay })}
                >
                  全天
                </button>
              </div>

              <div className="calendar-dt-row">
                <div className={`flex flex-col gap-1${endDateUnavailable ? " calendar-field-unavailable" : ""}`}>
                  <label className="menu-desc ml-1">{repeating ? "重复结束日期" : "结束日期"}</label>
                  <Input
                    type="date"
                    value={endDate}
                    min={draft.date}
                    disabled={endDateUnavailable}
                    onChange={e => onChange({ ...draft, endDate: e.target.value })}
                  />
                </div>
                <div className={`flex flex-col gap-1${draft.allDay ? " calendar-field-unavailable" : ""}`}>
                  <label className="menu-desc ml-1">结束时间</label>
                  <Input
                    type="time"
                    value={draft.endTime}
                    disabled={draft.allDay === true}
                    onChange={e => onChange({ ...draft, endTime: e.target.value })}
                  />
                </div>
                {/* 插件的「永远」：重复时是重复到永远；不重复时它和「全天」是同一个开关 */}
                <button
                  type="button"
                  className="calendar-dt-toggle"
                  data-active={(repeating ? draft.forever : draft.allDay) ? "true" : undefined}
                  disabled={locked}
                  onClick={() => {
                    if (repeating) onChange({ ...draft, forever: !draft.forever });
                    else onChange({ ...draft, allDay: !draft.allDay });
                  }}
                >
                  永远
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label className="menu-desc ml-1">开始日期</label>
                  <Input
                    type="date"
                    value={draft.date}
                    onChange={e => changeStartDate(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="menu-desc ml-1">结束日期</label>
                  <Input
                    type="date"
                    value={endDate}
                    min={draft.date}
                    onChange={e => onChange({ ...draft, endDate: e.target.value })}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label className="menu-desc ml-1">开始时间</label>
                  <Input
                    type="time"
                    value={draft.startTime}
                    onChange={e => changeStartTime(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="menu-desc ml-1">结束时间</label>
                  <Input
                    type="time"
                    value={draft.endTime}
                    onChange={e => onChange({ ...draft, endTime: e.target.value })}
                  />
                </div>
              </div>
            </>
          )}

          <div className="flex flex-col gap-1">
            <label className="menu-desc ml-1">事项</label>
            <Input
              value={draft.title}
              onChange={e => onChange({ ...draft, title: e.target.value })}
              placeholder="例如：部门周会"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="menu-desc ml-1">地点</label>
            <Input
              value={draft.location}
              onChange={e => onChange({ ...draft, location: e.target.value })}
              placeholder="例如：公司会议室 / 家里 / 商场"
            />
          </div>

          {withUserExtras ? (
            <>
              <div className="calendar-plugin-field">
                <label className="menu-desc">重复日程</label>
                <select
                  className="ui-select"
                  value={frequency}
                  disabled={locked}
                  onChange={e => changeFrequency(e.target.value as CalendarRepeatFrequency)}
                >
                  {REPEAT_OPTIONS.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </div>

              {frequency === "weekly" ? (
                <div className="calendar-plugin-field">
                  <label className="menu-desc">每周重复日</label>
                  <div className="calendar-weekday-picker">
                    {WEEKDAY_CHIPS.map(([day, label]) => (
                      <button
                        key={day}
                        type="button"
                        className="calendar-weekday-chip"
                        data-active={weekdays.includes(day) ? "true" : "false"}
                        disabled={locked}
                        onClick={() => toggleWeekday(day)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {frequency === "monthly" ? (
                <div className="calendar-plugin-field">
                  <label className="menu-desc">每月重复日期（1–31号）</label>
                  <div className="calendar-month-rule-row">
                    <Input
                      type="number"
                      min={1}
                      max={31}
                      inputMode="numeric"
                      value={draft.monthLastDay ? "" : (draft.monthDay ?? dayOfMonth(draft.date))}
                      placeholder={draft.monthLastDay ? "无需填写" : ""}
                      disabled={draft.monthLastDay === true || locked}
                      onChange={e => onChange({ ...draft, monthDay: e.target.value })}
                    />
                    <button
                      type="button"
                      className="calendar-month-last-button"
                      data-active={draft.monthLastDay ? "true" : "false"}
                      disabled={locked}
                      onClick={toggleMonthLastDay}
                    >
                      最后一天
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="calendar-plugin-field">
                <label className="menu-desc">备注</label>
                <textarea
                  className="ui-textarea"
                  rows={4}
                  value={draft.note || ""}
                  onChange={e => onChange({ ...draft, note: e.target.value })}
                  placeholder="可选：补充背景、准备事项或其他说明"
                />
              </div>

              <div className="calendar-plugin-field">
                <label className="menu-desc">待办清单</label>
                <div>
                  <div className="calendar-checklist" data-wide={(draft.todos || []).some(isProgressTodo) ? "true" : undefined}>
                    {(draft.todos || []).map((todo, index) => (
                      <div key={todo.id} className="calendar-check-row">
                        {todo.bullet ? (
                          <span className="calendar-bullet-mark" aria-hidden="true">•</span>
                        ) : isProgressTodo(todo) ? (
                          <TodoLead todo={todo} color={draft.colorKey ?? pickScheduleColorKey(draft.startTime || "")} />
                        ) : (
                          <input
                            type="checkbox"
                            checked={todo.done}
                            onChange={() => {
                              const todos = [...(draft.todos || [])];
                              todos[index] = { ...todo, done: !todo.done };
                              onChange({ ...draft, todos });
                            }}
                          />
                        )}
                        <TodoInputShell todo={todo}>
                          <Input
                            value={todo.text}
                            placeholder={todo.bullet ? "要点" : "待办事项"}
                            onChange={e => {
                              const todos = [...(draft.todos || [])];
                              todos[index] = { ...todo, text: e.target.value };
                              onChange({ ...draft, todos });
                            }}
                          />
                        </TodoInputShell>
                        <TodoMoreMenu
                          todo={todo}
                          buttonClassName="calendar-icon-button"
                          onChange={(next) => {
                            const todos = [...(draft.todos || [])];
                            todos[index] = next;
                            onChange({ ...draft, todos });
                          }}
                          onDelete={() => onChange({ ...draft, todos: (draft.todos || []).filter((_, i) => i !== index) })}
                        />
                        {isProgressTodo(todo) ? (
                          <TodoProgressFields
                            todo={todo}
                            onChange={(next) => {
                              const todos = [...(draft.todos || [])];
                              todos[index] = next;
                              onChange({ ...draft, todos });
                            }}
                          />
                        ) : null}
                      </div>
                    ))}
                  </div>
                  <div className="calendar-add-rows">
                    <TodoAddButtons className="calendar-add-row" onAdd={(todo) => onChange({ ...draft, todos: [...(draft.todos || []), todo] })} />
                  </div>
                </div>
              </div>
            </>
          ) : null}

          <div className="flex flex-col gap-1">
            <label className="menu-desc ml-1">图标（点选，再点一次取消）</label>
            <div className="calendar-emoji-row">
              {draft.emoji && !EMOJI_PRESETS.includes(draft.emoji) ? (
                <button
                  type="button"
                  className="calendar-emoji-preset"
                  data-active="true"
                  onClick={() => onChange({ ...draft, emoji: "" })}
                  aria-label={`取消 ${draft.emoji}`}
                >
                  {draft.emoji}
                </button>
              ) : null}
              {EMOJI_PRESETS.map(emoji => (
                <button
                  key={emoji}
                  type="button"
                  className="calendar-emoji-preset"
                  data-active={draft.emoji === emoji ? "true" : undefined}
                  onClick={() => onChange({ ...draft, emoji: draft.emoji === emoji ? "" : emoji })}
                  aria-label={`使用 ${emoji}`}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="menu-desc ml-1">颜色</label>
            <div className="calendar-color-picker">
              <button
                type="button"
                className="calendar-color-swatch calendar-color-swatch-auto"
                data-active={!draft.colorKey ? "true" : undefined}
                onClick={() => onChange({ ...draft, colorKey: undefined })}
              >
                自动
              </button>
              {CALENDAR_COLOR_KEYS.map(key => (
                <button
                  key={key}
                  type="button"
                  className="calendar-color-swatch"
                  data-color={key}
                  data-active={draft.colorKey === key ? "true" : undefined}
                  onClick={() => onChange({ ...draft, colorKey: key })}
                  aria-label={`颜色：${COLOR_LABELS[key]}`}
                  title={COLOR_LABELS[key]}
                />
              ))}
            </div>
          </div>

          {draft.id ? (
            <button type="button" className="ui-btn ui-btn-outline calendar-delete-btn" onClick={onDelete}>
              <Trash2 size={16} />
              删除该事项
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
