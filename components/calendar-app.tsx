"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, Check, ChevronLeft, ChevronRight, Plus, Trash2, Wand2, X } from "lucide-react";
import { Avatar } from "./ui/primitives";
import { SessionCustomCSS } from "@/components/ui/session-custom-css";
import { NightSideSwitch, NightSideTabs, useNightDraft } from "@/components/ui/night-side-tabs";
import { getNightBinding, nightSlotKeys, setNightBinding, useNightText } from "@/lib/night-mode";
import CSSSchemeBar from "@/components/ui/css-scheme-picker";
import { CALENDAR_CSS_EXAMPLE } from "@/lib/css-examples";
import { kvGet, kvSet, kvRemove } from "@/lib/kv-db";
import { Input } from "./ui/form";
import type { CalendarOwnerType, CalendarScheduleItem, CalendarWeekPlan } from "@/lib/calendar-types";
import {
  CALENDAR_DAYS_PER_PAGE_OPTIONS,
  CALENDAR_THEMES,
  deleteCalendarScheduleItem,
  loadCalendarConfig,
  loadOwnerCalendarPlans,
  saveCalendarConfig,
  upsertCalendarScheduleItem,
  validateScheduleDraft,
} from "@/lib/calendar-storage";
import { createDefaultScheduleDraft, generateWeeklyCalendarSchedule } from "@/lib/calendar-engine";
import { loadCharacters } from "@/lib/character-storage";
import { loadChatSessions } from "@/lib/chat-storage";
import { resolveUserIdentity } from "@/lib/settings-storage";
import {
  formatIsoDate,
  getWeekStartIso,
  normalizeTime,
  parseIsoDate,
  pickScheduleColorKey,
  sanitizeScheduleEmoji,
} from "@/lib/calendar-utils";
import {
  buildMenstrualDayMap,
  cancelFinishCurrentPeriod,
  cancelCurrentPeriodStart,
  finishCurrentPeriod,
  getMenstrualSummary,
  isMenstrualPeriodStale,
  loadMenstrualConfig,
  loadMenstrualRecords,
  startCurrentPeriod,
  type MenstrualRecord,
} from "@/lib/menstrual-storage";
import { CalendarMonthPage } from "./calendar/month-page";
import { CalendarDetailPage } from "./calendar/detail-page";
import { CalendarEventEditModal, type CalendarEventDraft } from "./calendar/event-edit-modal";
import {
  CALENDAR_EXTRAS_UPDATED_EVENT,
  loadCalendarExtras,
  activeCalendarMemos,
  normalizeCalendarTodos,
  reportEventTodosChanged,
  changeEventTodo,
  changeMemoTodo,
  setEventTodoDone,
  setMemoTodoDone,
  updateCalendarExtras,
  calendarItemFlags,
  type CalendarEventDetails,
} from "@/lib/calendar-extras";
import { CalendarScheduleBanners, buildBannerGroups, memoColor } from "./calendar/schedule-banners";
import {
  clampInt,
  createRecurringSeries,
  deleteSeriesOccurrences,
  ensureForeverSeries,
  pruneEmptySeries,
  updateEntireSeries,
} from "@/lib/calendar-recurrence";
import {
  CalendarConfirmSheet,
  CalendarSeriesDeleteChoice,
  CalendarSeriesSaveChoice,
  CalendarToolModal,
  type CalendarConfirmRequest,
  type CalendarToolNav,
  type CalendarToolView,
} from "./calendar/calendar-tools";
import { CalendarSettingsPage, type CalendarSettingsSection } from "./calendar/calendar-settings-page";
import { MenstrualSettingsSection } from "./calendar/menstrual-settings-section";

type OwnerOption = {
  key: string;
  ownerType: CalendarOwnerType;
  ownerId: string;
  name: string;
  avatar?: string | null;
};

function buildOwnerOptions(): OwnerOption[] {
  const options: OwnerOption[] = [];
  const identity = resolveUserIdentity(undefined, "calendar") ?? resolveUserIdentity() ?? null;
  options.push({
    key: "user:me",
    ownerType: "user",
    ownerId: "self",
    name: identity?.name?.trim() || "我",
    avatar: identity?.avatarUrl || null,
  });
  for (const char of loadCharacters()) {
    options.push({
      key: `character:${char.id}`,
      ownerType: "character",
      ownerId: char.id,
      name: char.name,
      avatar: char.avatar,
    });
  }
  return options;
}

function formatSimpleDate(dateText: string | null): string {
  if (!dateText) return "待记录";
  const date = parseIsoDate(dateText);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function PhoneCalendarApp({
  onClose,
  onNotice,
}: {
  onClose: () => void;
  onNotice?: (text: string) => void;
}) {
  const todayIso = formatIsoDate(new Date());
  const [owners, setOwners] = useState<OwnerOption[]>(() => buildOwnerOptions());
  const [selectedKey, setSelectedKey] = useState<string>(() => owners[0]?.key ?? "user:me");
  const [view, setView] = useState<"month" | "detail">("month");
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);
  const [detailKey, setDetailKey] = useState(0);
  const [ownerPlans, setOwnerPlans] = useState<CalendarWeekPlan[]>([]);
  const [config, setConfig] = useState(() => loadCalendarConfig());
  const [menstrualConfig, setMenstrualConfig] = useState(() => loadMenstrualConfig());
  const [menstrualRecords, setMenstrualRecords] = useState<MenstrualRecord[]>(() => loadMenstrualRecords());
  const [showThemePanel, setShowThemePanel] = useState(false);
  const [showSettingsPage, setShowSettingsPage] = useState(false);
  const [showDaysPanel, setShowDaysPanel] = useState(false);
  /** 设置页一进来展开哪一栏；详情页的周期设置按钮直接打开经期设置 */
  const [settingsSection, setSettingsSection] = useState<CalendarSettingsSection | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [showGenerateConfirm, setShowGenerateConfirm] = useState(false);
  const [showAutoConfirm, setShowAutoConfirm] = useState(false);
  const [fabMenuOpen, setFabMenuOpen] = useState(false);
  const autoAttemptedRef = useRef<Set<string>>(new Set());
  const [editingItem, setEditingItem] = useState<(CalendarEventDraft & { originalDate?: string }) | null>(null);
  const autoGenerateEnabled = config.autoGenerateEnabled;

  const [calendarCustomCss, setCalendarCustomCss] = useState(() =>
    typeof window !== "undefined" ? kvGet("calendar-custom-css") || "" : ""
  );
  const [appliedCalendarCss, setAppliedCalendarCss] = useState(() =>
    typeof window !== "undefined" ? kvGet("calendar-custom-css") || "" : ""
  );
  // 主题面板顶上的「日间模式 | 某套搭配」同时管主题和 CSS；主题点了先放草稿，「应用」才存。
  // 右边换了一套搭配，那套的主题重新读
  const nightCss = useNightDraft(nightSlotKeys.calendar);
  const calendarTheme = useNightText(nightSlotKeys.calendarTheme, config.theme);
  const [themeDraft, setThemeDraft] = useState<{ day: string; night: string } | null>(null);
  useEffect(() => {
    if (!showThemePanel) { setThemeDraft(null); return; }
    const binding = getNightBinding(nightSlotKeys.calendarTheme, nightCss.target);
    setThemeDraft(prev => ({ day: prev?.day ?? config.theme, night: binding?.kind === "own" ? binding.value : "" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showThemePanel, nightCss.target]);
  // 面板开着时日历按正在改的那一侧预览（夜间没选就是跟随日间）
  const shownTheme = themeDraft
    ? (nightCss.side === "night" ? themeDraft.night || themeDraft.day : themeDraft.day)
    : calendarTheme;
  const editingCss = nightCss.side === "night" ? nightCss.draft : calendarCustomCss;
  const setEditingCss = nightCss.side === "night" ? nightCss.setDraft : setCalendarCustomCss;
  const handleApplyCalendarCss = () => {
    const trimmed = calendarCustomCss.trim();
    if (trimmed) kvSet("calendar-custom-css", trimmed);
    else kvRemove("calendar-custom-css");
    nightCss.commit();
    if (themeDraft) {
      if (themeDraft.day !== config.theme) {
        const nextConfig = { ...config, theme: themeDraft.day as typeof config.theme };
        setConfig(nextConfig);
        saveCalendarConfig(nextConfig);
      }
      setNightBinding(nightSlotKeys.calendarTheme, themeDraft.night ? { kind: "own", value: themeDraft.night } : null, nightCss.target);
    }
    setAppliedCalendarCss(trimmed);
    window.dispatchEvent(new CustomEvent("calendar-css-updated", { detail: trimmed }));
  };
  // 小卷等外部来源实时更新日历自定义 CSS
  useEffect(() => {
    const onCSSUpdate = (e: Event) => {
      const css = (e as CustomEvent).detail || "";
      setAppliedCalendarCss(css);
      setCalendarCustomCss(css);
    };
    window.addEventListener("calendar-css-updated", onCSSUpdate);
    return () => window.removeEventListener("calendar-css-updated", onCSSUpdate);
  }, []);

  const selectedOwner = useMemo(
    () => owners.find(owner => owner.key === selectedKey) ?? owners[0] ?? null,
    [owners, selectedKey],
  );
  const weekStart = useMemo(() => getWeekStartIso(parseIsoDate(selectedDate)), [selectedDate]);

  const [extras, setExtras] = useState(() => loadCalendarExtras());
  useEffect(() => {
    const reload = () => setExtras(loadCalendarExtras());
    window.addEventListener(CALENDAR_EXTRAS_UPDATED_EVENT, reload);
    return () => window.removeEventListener(CALENDAR_EXTRAS_UPDATED_EVENT, reload);
  }, []);

  const itemsByDate = useMemo(() => {
    const map = new Map<string, CalendarScheduleItem[]>();
    for (const plan of ownerPlans) {
      for (const item of plan.items) {
        const list = map.get(item.date) || [];
        list.push(item);
        map.set(item.date, list);
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.startTime.localeCompare(b.startTime));
    }
    return map;
  }, [ownerPlans]);

  /** 时间轴用的那份：全天日程挪去顶部横幅，不在时间轴上占格子 */
  const timelineItemsByDate = useMemo(() => {
    if (selectedOwner?.ownerType !== "user") return itemsByDate;
    const map = new Map<string, CalendarScheduleItem[]>();
    for (const [date, list] of itemsByDate) {
      map.set(date, list.filter(item => extras.eventDetails[item.id]?.allDay !== true));
    }
    return map;
  }, [extras, itemsByDate, selectedOwner]);

  const bannerGroups = useMemo(
    () => buildBannerGroups(
      selectedDate,
      // 日程和备忘录横幅只在自己的日历上出；看角色日历时只剩节假日。
      // 给全部日程：标记了的待办截止在别的日子，要从别的日程里找
      selectedOwner?.ownerType === "user" ? [...itemsByDate.values()].flat() : [],
      selectedOwner?.ownerType === "user" ? extras : { ...extras, memos: [], eventDetails: {} },
      config,
      todayIso,
    ),
    [config, extras, itemsByDate, selectedDate, selectedOwner, todayIso],
  );

  /** 时间轴事件块右上角的小标记：标记了一面红旗、不让 TA 看到一只闭眼（只有自己的日历有） */
  const timelineMarks = useMemo(() => {
    const map = new Map<string, { flagged: boolean; hidden: boolean }>();
    if (selectedOwner?.ownerType !== "user") return map;
    for (const [id, details] of Object.entries(extras.eventDetails)) {
      if (details.flagged === true || details.hiddenFromChar === true) {
        map.set(id, { flagged: details.flagged === true, hidden: details.hiddenFromChar === true });
      }
    }
    return map;
  }, [extras, selectedOwner]);

  /** 月历格子底下的备忘录截止小圆点：日期 → 每个待办一个颜色 */
  const memoDotsByDate = useMemo(() => {
    const map = new Map<string, string[]>();
    if (selectedOwner?.ownerType !== "user") return map;
    for (const memo of activeCalendarMemos(extras.memos)) {
      for (const todo of normalizeCalendarTodos(memo.checklist)) {
        if (!todo.dueDate) continue;
        const colors = map.get(todo.dueDate) || [];
        colors.push(memoColor(memo.bannerColor, todo));
        map.set(todo.dueDate, colors);
      }
    }
    return map;
  }, [extras, selectedOwner]);

  // ── 备忘录 / 一键清除 / 知情角色 ──
  const [toolView, setToolView] = useState<CalendarToolView | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<CalendarConfirmRequest | null>(null);
  const toolNav = useMemo<CalendarToolNav>(() => ({
    go: setToolView,
    confirm: setConfirmRequest,
    notify: (message) => onNotice?.(message),
  }), [onNotice]);
  const accessCharacters = useMemo(
    () => (toolView?.kind === "access"
      ? loadCharacters().map(char => ({ id: char.id, name: char.name, avatar: char.avatar || undefined }))
      : []),
    [toolView],
  );

  // 经期标注：覆盖月历页 ±1 年范围
  const cycleMap = useMemo(() => {
    if (selectedOwner?.ownerType !== "user") return null;
    const today = parseIsoDate(todayIso);
    const start = formatIsoDate(new Date(today.getFullYear() - 1, today.getMonth(), 1));
    const end = formatIsoDate(new Date(today.getFullYear() + 1, today.getMonth() + 1, 0));
    return buildMenstrualDayMap(start, end, menstrualRecords, menstrualConfig);
  }, [selectedOwner, todayIso, menstrualRecords, menstrualConfig]);

  const menstrualSummary = useMemo(
    () => getMenstrualSummary(menstrualRecords, menstrualConfig, selectedDate),
    [menstrualRecords, menstrualConfig, selectedDate],
  );

  useEffect(() => {
    setOwners(buildOwnerOptions());
    // 「永远」的重复日程往后补（平时是空操作）
    try {
      ensureForeverSeries();
    } catch (error) {
      console.warn("[calendar] 补永久重复日程失败", error);
    }
  }, []);

  const refreshPlans = () => {
    if (!selectedOwner) return;
    setOwnerPlans(loadOwnerCalendarPlans(selectedOwner.ownerType, selectedOwner.ownerId));
  };

  useEffect(() => {
    if (!selectedOwner) return;
    setOwnerPlans(loadOwnerCalendarPlans(selectedOwner.ownerType, selectedOwner.ownerId));
  }, [selectedOwner]);

  // 聊天/工具调用改动日程后刷新
  useEffect(() => {
    const handler = () => {
      if (!selectedOwner) return;
      setOwnerPlans(loadOwnerCalendarPlans(selectedOwner.ownerType, selectedOwner.ownerId));
    };
    window.addEventListener("calendar-updated", handler);
    return () => window.removeEventListener("calendar-updated", handler);
  }, [selectedOwner]);

  // 每周自动生成（仅角色）
  useEffect(() => {
    if (!selectedOwner || !autoGenerateEnabled || selectedOwner.ownerType !== "character" || isGenerating) return;
    const autoKey = `${selectedOwner.ownerType}:${selectedOwner.ownerId}:${weekStart}`;
    if (autoAttemptedRef.current.has(autoKey)) return;
    const existing = loadOwnerCalendarPlans(selectedOwner.ownerType, selectedOwner.ownerId)
      .find(plan => plan.weekStart === weekStart);
    if (existing && existing.items.length > 0) return;
    void (async () => {
      autoAttemptedRef.current.add(autoKey);
      setIsGenerating(true);
      const result = await generateWeeklyCalendarSchedule(selectedOwner.ownerType, selectedOwner.ownerId, weekStart);
      setIsGenerating(false);
      if (!result.success) {
        onNotice?.(result.error || "自动生成失败");
        return;
      }
      refreshPlans();
      onNotice?.("已自动生成本周角色日程");
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoGenerateEnabled, isGenerating, selectedOwner, weekStart]);

  // ── 事件编辑 ──
  const openNewDraft = (date: string) => {
    const base = createDefaultScheduleDraft(date);
    setEditingItem({
      date: base.date,
      startTime: base.startTime,
      endTime: base.endTime,
      location: base.location,
      title: base.title,
      emoji: base.emoji,
    });
  };

  const openEditItem = (item: CalendarScheduleItem) => {
    const extras = loadCalendarExtras();
    const details = extras.eventDetails[item.id];
    // 重复系列里的一次：带上系列的规则，编辑框里锁住不让改（和插件一样）
    const series = details?.seriesId ? extras.series[details.seriesId] : undefined;
    const itemDate = parseIsoDate(item.date);
    setEditingItem({
      id: item.id,
      date: item.date,
      endDate: item.date,
      originalDate: item.date,
      startTime: item.startTime,
      endTime: item.endTime,
      location: item.location,
      title: item.title,
      emoji: item.emoji || "",
      colorKey: item.colorKey,
      allDay: details?.allDay === true,
      flagged: details?.flagged === true,
      hiddenFromChar: details?.hiddenFromChar === true,
      note: details?.note || "",
      todos: details?.todos ? details.todos.map((todo) => ({ ...todo })) : [],
      ...(series ? {
        seriesId: series.id,
        frequency: series.frequency,
        forever: series.forever,
        weekdays: series.weekdays?.length ? series.weekdays : [itemDate.getDay()],
        monthDay: String(clampInt(series.monthDay, itemDate.getDate(), 1, 31)),
        monthLastDay: series.monthLastDay === true,
        // 结束日期那格这时是「重复结束日期」
        endDate: series.untilDate || item.date,
      } : {}),
    });
  };

  /** 日程的附加信息跟着条目 id 走。多天日程每天一条，各存一份拷贝。 */
  /** todosOnFirstOnly：跨天日程拆成的几段算同一件事，待办只挂在第一段，不然每段各一份要勾好几遍 */
  const writeEventDetails = (itemIds: string[], draft: CalendarEventDraft, options: { todosOnFirstOnly?: boolean } = {}) => {
    const todos = normalizeCalendarTodos(draft.todos);
    const note = (draft.note || "").trim();
    const allDay = draft.allDay === true;
    const extras = loadCalendarExtras();
    const eventDetails = { ...extras.eventDetails };
    const now = new Date().toISOString();
    // 编辑已有日程时在编辑框里勾掉的待办，也要报给角色的「完成待办后回应」
    const todosBefore = draft.id ? extras.eventDetails[draft.id]?.todos : undefined;
    itemIds.forEach((id, index) => {
      const itemTodos = options.todosOnFirstOnly && index > 0 ? [] : todos;
      if (!note && !allDay && itemTodos.length === 0 && !draft.flagged && !draft.hiddenFromChar && !eventDetails[id]?.seriesId) {
        // 全都空着就不留记录，免得附加信息表里堆满空壳；
        // 重复系列里的条目例外，记录里的 seriesId 是它和系列的唯一联系
        delete eventDetails[id];
        return;
      }
      const details: CalendarEventDetails = {
        note,
        allDay,
        ...calendarItemFlags(draft),
        // 每天各自一份：勾完第一天的待办不该把第二天的也勾上。
        // 已经带着本条前缀的不再加，不然每编辑一次 id 就变一次，提醒去重全乱
        todos: itemTodos.map((todo) => ({ ...todo, id: todo.id.startsWith(`${id}_`) ? todo.id : `${id}_${todo.id}` })),
        seriesId: eventDetails[id]?.seriesId ?? null,
        updatedAt: now,
      };
      eventDetails[id] = details;
    });
    updateCalendarExtras({ eventDetails });
    if (draft.id) reportEventTodosChanged(draft.id, todosBefore, eventDetails[draft.id]?.todos);
  };

  const [askSeriesScope, setAskSeriesScope] = useState(false);

  /**
   * 跨天：不重复、不是全天、结束日期在后面，而且结束时间不晚于开始时间（比如今天 15:00 到明天 08:00）。
   * 结束时间晚于开始时间的多天照旧是「每天同一段时间」。
   */
  const isOvernightDraft = (draft: CalendarEventDraft): boolean => {
    if ((draft.frequency ?? "none") !== "none" || draft.allDay === true || draft.seriesId) return false;
    const endDate = draft.endDate || draft.date;
    if (endDate <= draft.date) return false;
    const start = normalizeTime(draft.startTime);
    const end = normalizeTime(draft.endTime);
    return Boolean(start && end && end <= start);
  };

  const handleSaveDraft = () => {
    if (!selectedOwner || !editingItem) return;
    const error = validateScheduleDraft(editingItem, { allowOvernight: isOvernightDraft(editingItem) });
    if (error) {
      onNotice?.(error);
      return;
    }
    if (selectedOwner.ownerType === "user") {
      // 重复系列里的一次：先问改这一次还是整个系列
      if (editingItem.seriesId && loadCalendarExtras().series[editingItem.seriesId]) {
        setAskSeriesScope(true);
        return;
      }
      if ((editingItem.frequency ?? "none") !== "none") {
        saveAsSeries(editingItem);
        return;
      }
    }
    saveSingle(editingItem, false);
  };

  const seriesFields = (draft: CalendarEventDraft) => ({
    startTime: draft.startTime,
    endTime: draft.endTime,
    location: draft.location,
    title: draft.title,
    emoji: sanitizeScheduleEmoji(draft.emoji),
    colorKey: draft.colorKey,
  });

  const seriesDetails = (draft: CalendarEventDraft) => ({
    note: draft.note || "",
    allDay: draft.allDay === true,
    todos: normalizeCalendarTodos(draft.todos),
    flagged: draft.flagged === true,
    hiddenFromChar: draft.hiddenFromChar === true,
  });

  const saveAsSeries = (draft: CalendarEventDraft) => {
    const frequency = draft.frequency ?? "none";
    if (frequency === "none") return;
    const result = createRecurringSeries({
      fields: seriesFields(draft),
      details: seriesDetails(draft),
      frequency,
      rule: {
        weekdays: [...(draft.weekdays ?? [parseIsoDate(draft.date).getDay()])].sort((a, b) => a - b),
        monthDay: clampInt(draft.monthDay, parseIsoDate(draft.date).getDate(), 1, 31),
        monthLastDay: draft.monthLastDay === true,
      },
      startDate: draft.date,
      untilDate: draft.endDate || "",
      forever: draft.forever === true,
      // 已有的单次日程改成重复：它自己就是第一次
      existingItemId: draft.id,
    });
    if (!result.ok) {
      onNotice?.(result.error);
      return;
    }
    setEditingItem(null);
    refreshPlans();
    onNotice?.(result.message);
  };

  const saveWholeSeries = (draft: CalendarEventDraft) => {
    if (!draft.id || !draft.seriesId) return;
    const result = updateEntireSeries({
      seriesId: draft.seriesId,
      currentItemId: draft.id,
      fields: seriesFields(draft),
      details: seriesDetails(draft),
      untilDate: draft.endDate || "",
    });
    if (!result.ok) {
      onNotice?.(result.error);
      return;
    }
    setEditingItem(null);
    refreshPlans();
    onNotice?.(result.message);
  };

  /** 普通保存。singleDay：重复系列里「仅修改这一次」——结束日期那格是重复结束日期，不能当成多天 */
  const saveSingle = (draft: CalendarEventDraft & { originalDate?: string }, singleDay: boolean) => {
    if (!selectedOwner) return;
    const editingItem = draft;
    const startDate = editingItem.date;
    const endDate = singleDay ? startDate : (editingItem.endDate || editingItem.date);
    if (endDate < startDate) {
      onNotice?.("结束日期不能早于开始日期");
      return;
    }
    const dayCount = Math.round((parseIsoDate(endDate).getTime() - parseIsoDate(startDate).getTime()) / 86400000) + 1;
    if (dayCount > 31) {
      onNotice?.("一次最多创建 31 天的日程");
      return;
    }
    const firstWeekStart = getWeekStartIso(parseIsoDate(startDate));
    // 跨周移动：先从原来的周删除
    if (editingItem.id && editingItem.originalDate) {
      const originalWeekStart = getWeekStartIso(parseIsoDate(editingItem.originalDate));
      if (originalWeekStart !== firstWeekStart) {
        deleteCalendarScheduleItem(selectedOwner.ownerType, selectedOwner.ownerId, originalWeekStart, editingItem.id);
      }
    }
    // 跨天：一件事拆成每天一段——第一天从开始到 23:59，中间整天，最后一天从 00:00 到结束；
    // 结束正好是 00:00 的话最后一天那段是空的，不生成
    const overnight = !singleDay && isOvernightDraft(editingItem);
    const endTime = normalizeTime(editingItem.endTime) || editingItem.endTime;
    const pieceCount = overnight && endTime === "00:00" ? dayCount - 1 : dayCount;
    // 多天：第一天沿用原 id（编辑场景），其余每天各生成一条独立日程
    const savedIds: string[] = [];
    for (let offset = 0; offset < pieceCount; offset++) {
      const day = parseIsoDate(startDate);
      day.setDate(day.getDate() + offset);
      const dayIso = formatIsoDate(day);
      // id 在这里就定下来，附加信息才知道挂到哪条上
      const itemId = (offset === 0 && editingItem.id)
        ? editingItem.id
        : `calendar_item_${Date.now()}_${offset}_${Math.random().toString(36).slice(2, 8)}`;
      savedIds.push(itemId);
      upsertCalendarScheduleItem(selectedOwner.ownerType, selectedOwner.ownerId, getWeekStartIso(parseIsoDate(dayIso)), {
        id: itemId,
        date: dayIso,
        startTime: overnight && offset > 0 ? "00:00" : editingItem.startTime,
        endTime: overnight && offset < dayCount - 1 ? "23:59" : editingItem.endTime,
        location: editingItem.location,
        title: editingItem.title,
        emoji: sanitizeScheduleEmoji(editingItem.emoji),
        source: "manual",
        colorKey: editingItem.colorKey ?? pickScheduleColorKey(editingItem.startTime),
      });
    }
    writeEventDetails(savedIds, editingItem, { todosOnFirstOnly: overnight });
    setEditingItem(null);
    refreshPlans();
    if (overnight) {
      const end = parseIsoDate(endDate);
      onNotice?.(`跨天日程已保存，到 ${end.getMonth() + 1}月${end.getDate()}日 ${endTime} 结束`);
    } else {
      onNotice?.(dayCount > 1 ? `已创建 ${dayCount} 天的日程` : "日程已保存");
    }
  };

  const [askDeleteScope, setAskDeleteScope] = useState(false);

  const handleDeleteRequest = () => {
    if (!selectedOwner || !editingItem?.id) return;
    // 重复系列里的一次：先问删这一次、这一次及以后，还是整个系列
    if (selectedOwner.ownerType === "user" && editingItem.seriesId && loadCalendarExtras().series[editingItem.seriesId]) {
      setAskDeleteScope(true);
      return;
    }
    handleDeleteItem();
  };

  /** following：删这一次及以后；否则整个系列 */
  const deleteSeries = (draft: CalendarEventDraft & { originalDate?: string }, following: boolean) => {
    if (!draft.seriesId) return;
    // 编辑框里改过日期也按原来那天算
    const result = deleteSeriesOccurrences(draft.seriesId, following ? (draft.originalDate || draft.date) : "");
    if (!result.ok) {
      onNotice?.(result.error);
      return;
    }
    setEditingItem(null);
    refreshPlans();
    onNotice?.(result.message);
  };

  const handleDeleteItem = () => {
    if (!selectedOwner || !editingItem?.id) return;
    const targetWeekStart = getWeekStartIso(parseIsoDate(editingItem.originalDate || editingItem.date));
    deleteCalendarScheduleItem(selectedOwner.ownerType, selectedOwner.ownerId, targetWeekStart, editingItem.id);
    // 附加信息跟着条目走，条目没了它也得走，否则表里会攒一堆孤儿
    const extras = loadCalendarExtras();
    if (extras.eventDetails[editingItem.id]) {
      const eventDetails = { ...extras.eventDetails };
      delete eventDetails[editingItem.id];
      updateCalendarExtras({ eventDetails });
      // 重复系列删到一次不剩，规则也一起删
      pruneEmptySeries();
    }
    setEditingItem(null);
    refreshPlans();
    onNotice?.("日程已删除");
  };

  const handleGenerate = async () => {
    if (!selectedOwner || isGenerating || selectedOwner.ownerType !== "character") return;
    setShowGenerateConfirm(false);
    setIsGenerating(true);
    const result = await generateWeeklyCalendarSchedule(selectedOwner.ownerType, selectedOwner.ownerId, weekStart);
    setIsGenerating(false);
    if (!result.success) {
      onNotice?.(result.error || "生成失败");
      return;
    }
    refreshPlans();
    onNotice?.("本周日程已生成");
  };

  // ── 经期 ──
  const refreshMenstrual = () => {
    setMenstrualConfig(loadMenstrualConfig());
    setMenstrualRecords(loadMenstrualRecords());
  };

  const openSettings = (section: CalendarSettingsSection | null) => {
    setSettingsSection(section);
    setShowSettingsPage(true);
  };

  // 上一次忘了点「经期走了」、已经过去很久：这一天可以直接点「经期来了」（上一次按设定天数自动结束），
  // 也不能再在这一天点「经期走了」——那会记下一次长达好几周的经期
  const stalePeriodSelected = isMenstrualPeriodStale(menstrualConfig, selectedDate);
  const canCancelSelectedStart = menstrualSummary.currentPeriodStartDate === selectedDate && !menstrualSummary.todayFinished;
  const canStartSelected = !menstrualSummary.todayStarted && (!menstrualSummary.isPeriodActive || stalePeriodSelected);
  const canCancelSelectedFinish = menstrualSummary.todayFinished;
  const canFinishSelected =
    menstrualSummary.isPeriodActive &&
    !!menstrualSummary.currentPeriodStartDate &&
    selectedDate >= menstrualSummary.currentPeriodStartDate &&
    !menstrualSummary.todayFinished &&
    !stalePeriodSelected;

  const cycleStateForSelected = cycleMap?.get(selectedDate) ?? null;
  const cycleSummaryLine = cycleStateForSelected
    ? `周期 · ${cycleStateForSelected.label || cycleStateForSelected.shortLabel}`
    : menstrualSummary.isPeriodActive && menstrualSummary.currentPeriodStartDate && !stalePeriodSelected
      ? `本次经期从 ${formatSimpleDate(menstrualSummary.currentPeriodStartDate)} 开始`
      : menstrualSummary.latest
        ? null
        : "点「经期来了」开始记录与预测";

  // 详情页经期打卡行（仅用户视图）
  const cyclePanel = selectedOwner?.ownerType === "user" ? (
    <div className="calendar-cycle-line">
      <i className="calendar-cycle-dot" data-type={cycleStateForSelected?.type ?? "period"} aria-hidden="true" />
      <span className="calendar-cycle-line-text">{cycleSummaryLine ?? "周期记录"}</span>
      {canCancelSelectedStart ? (
        <button type="button" className="calendar-mini-btn" data-variant="primary" onClick={() => {
          setMenstrualConfig(cancelCurrentPeriodStart(selectedDate));
          setMenstrualRecords(loadMenstrualRecords());
          onNotice?.("已取消这一天的经期来了");
        }}>撤销来了</button>
      ) : (
        <button type="button" className="calendar-mini-btn" data-variant="primary" disabled={!canStartSelected} onClick={() => {
          setMenstrualConfig(startCurrentPeriod(selectedDate));
          setMenstrualRecords(loadMenstrualRecords());
          onNotice?.("已记录经期来了");
        }}>经期来了</button>
      )}
      {canCancelSelectedFinish ? (
        <button type="button" className="calendar-mini-btn" data-variant="primary" onClick={() => {
          const result = cancelFinishCurrentPeriod(selectedDate);
          if (!result.restored) {
            onNotice?.("这一天还没有记录经期走了");
            return;
          }
          setMenstrualConfig(result.config);
          setMenstrualRecords(result.records);
          onNotice?.("已取消这一天的经期走了");
        }}>撤销走了</button>
      ) : (
        <button type="button" className="calendar-mini-btn" data-variant="ghost" disabled={!canFinishSelected} onClick={() => {
          const result = finishCurrentPeriod(selectedDate);
          if (!result.saved) {
            onNotice?.("请先记录经期来了");
            return;
          }
          setMenstrualConfig(result.config);
          setMenstrualRecords(result.records);
          onNotice?.("已记录经期走了");
        }}>经期走了</button>
      )}
    </div>
  ) : null;

  const ownerStrip = (
    <section className="calendar-owner-strip hide-scrollbar">
      {owners.map(owner => (
        <button
          key={owner.key}
          type="button"
          className="calendar-owner-chip"
          data-active={owner.key === selectedKey ? "true" : undefined}
          onClick={() => {
            setFabMenuOpen(false);
            setSelectedKey(owner.key);
            setSelectedDate(todayIso);
          }}
        >
          <Avatar src={owner.avatar || undefined} name={owner.name} size="md" />
          <span>{owner.name}</span>
        </button>
      ))}
    </section>
  );

  const openDetail = (date: string) => {
    setSelectedDate(date);
    setDetailKey(k => k + 1);
    setView("detail");
  };

  return (
    <div className="calendar-app-shell" data-calendar-theme={shownTheme}>
      <SessionCustomCSS css={appliedCalendarCss || ""} scope=".calendar-app-shell" nightKey={nightSlotKeys.calendar} />
      <div className="calendar-app">
        {view === "month" ? (
          <CalendarMonthPage
            weekStartDay={config.weekStartDay}
            todayIso={todayIso}
            itemsByDate={itemsByDate}
            cycleMap={cycleMap}
            ownerStrip={ownerStrip}
            memoDotsByDate={memoDotsByDate}
            onPickDay={openDetail}
            onClose={onClose}
            onOpenTheme={() => setShowThemePanel(true)}
            onOpenSettings={() => openSettings(null)}
            onOpenAccess={() => setToolView({ kind: "access" })}
          />
        ) : (
          <CalendarDetailPage
            key={detailKey}
            initialDate={selectedDate}
            todayIso={todayIso}
            itemsByDate={timelineItemsByDate}
            itemMarks={timelineMarks}
            cycleMap={cycleMap}
            cyclePanel={cyclePanel}
            bannerPanel={(
              <CalendarScheduleBanners
                groups={bannerGroups}
                onOpenItem={openEditItem}
                onToggleEventTodo={setEventTodoDone}
                onToggleMemoTodo={setMemoTodoDone}
                onChangeEventTodo={changeEventTodo}
                onChangeMemoTodo={changeMemoTodo}
              />
            )}
            weekStartDay={config.weekStartDay}
            daysPerPage={config.daysPerPage}
            onOpenDaysPicker={() => setShowDaysPanel(true)}
            onOpenCycleSettings={selectedOwner?.ownerType === "user" ? () => openSettings("period") : null}
            onBack={() => setView("month")}
            onSelectedChange={setSelectedDate}
            onEditItem={openEditItem}
          />
        )}

        {fabMenuOpen ? <div className="calendar-fab-backdrop" onClick={() => setFabMenuOpen(false)} /> : null}
        <div className="calendar-fab-stack">
          {fabMenuOpen && selectedOwner?.ownerType === "user" ? (
            <div className="calendar-fab-menu caltool-fab-menu" role="menu">
              <button
                type="button"
                className="calendar-fab-menu-item"
                onClick={() => {
                  setFabMenuOpen(false);
                  openNewDraft(view === "detail" ? selectedDate : todayIso);
                }}
              >
                <span className="caltool-menu-icon" aria-hidden="true">＋</span>
                <span>添加日程</span>
              </button>
              <button
                type="button"
                className="calendar-fab-menu-item"
                onClick={() => {
                  setFabMenuOpen(false);
                  setToolView({ kind: "memoList" });
                }}
              >
                <span className="caltool-menu-icon" aria-hidden="true">☷</span>
                <span>备忘录</span>
              </button>
              <button
                type="button"
                className="calendar-fab-menu-item caltool-menu-danger"
                onClick={() => {
                  setFabMenuOpen(false);
                  setToolView({ kind: "clearMenu" });
                }}
              >
                <span className="caltool-menu-icon" aria-hidden="true">⌫</span>
                <span>一键清除</span>
              </button>
            </div>
          ) : null}
          {fabMenuOpen && selectedOwner?.ownerType === "character" ? (
            <div className="calendar-fab-menu" role="menu">
              <button
                type="button"
                className="calendar-fab-menu-item"
                onClick={() => {
                  setFabMenuOpen(false);
                  openNewDraft(view === "detail" ? selectedDate : todayIso);
                }}
              >
                <Plus size={15} />
                新增日程
              </button>
              <button
                type="button"
                className="calendar-fab-menu-item"
                disabled={isGenerating}
                onClick={() => {
                  setFabMenuOpen(false);
                  setShowGenerateConfirm(true);
                }}
              >
                <Wand2 size={15} />
                {isGenerating ? "生成中…" : "AI 生成本周"}
              </button>
              <button
                type="button"
                className="calendar-fab-menu-item"
                data-on={autoGenerateEnabled ? "true" : undefined}
                onClick={() => {
                  setFabMenuOpen(false);
                  setShowAutoConfirm(true);
                }}
              >
                <Bot size={15} />
                每周自动生成
                <i className="calendar-fab-menu-state">{autoGenerateEnabled ? "已开" : "已关"}</i>
              </button>
            </div>
          ) : null}
          <button
            type="button"
            className="calendar-fab calendar-fab-primary"
            data-loading={isGenerating ? "true" : undefined}
            onClick={() => setFabMenuOpen(prev => !prev)}
            aria-label="日程操作菜单"
            aria-expanded={fabMenuOpen}
          >
            <Plus size={20} style={{ transform: fabMenuOpen ? "rotate(45deg)" : undefined, transition: "transform 0.2s" }} />
          </button>
        </div>
      </div>

      {showThemePanel && (
        <div className="modal-overlay calendar-edit-modal-overlay" onClick={() => setShowThemePanel(false)}>
          <div className="calendar-edit-modal calendar-theme-modal" onClick={e => e.stopPropagation()}>
            <div className="calendar-theme-modal-head">
              <strong>主题</strong>
              <button type="button" onClick={() => setShowThemePanel(false)} className="calendar-icon-btn" aria-label="关闭">
                <X size={16} />
              </button>
            </div>
            <NightSideSwitch side={nightCss.side} onChange={nightCss.setSide} target={nightCss.target} onTarget={nightCss.setTarget} />
            <div className="calendar-theme-grid">
              {nightCss.side === "night" ? (
                <button
                  type="button"
                  className="calendar-theme-option"
                  data-active={themeDraft && !themeDraft.night ? "true" : undefined}
                  onClick={() => setThemeDraft(prev => prev && { ...prev, night: "" })}
                >
                  <span className="calendar-theme-swatch calendar-theme-swatch-follow" aria-hidden="true" />
                  <span>跟随日间</span>
                </button>
              ) : null}
              {CALENDAR_THEMES.map(theme => {
                const selected = nightCss.side === "night" ? themeDraft?.night : themeDraft?.day;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    className="calendar-theme-option"
                    data-active={selected === theme.id ? "true" : undefined}
                    onClick={() => setThemeDraft(prev => prev && (nightCss.side === "night" ? { ...prev, night: theme.id } : { ...prev, day: theme.id }))}
                  >
                    <span className="calendar-theme-swatch" data-theme-id={theme.id} aria-hidden="true" />
                    <span>{theme.name}</span>
                  </button>
                );
              })}
            </div>

            <div className="calendar-theme-css-label">自定义 CSS</div>
            <NightSideTabs state={nightCss} dayValue={calendarCustomCss} hideSwitch />
            <textarea
              className="calendar-css-textarea"
              value={editingCss}
              onChange={e => setEditingCss(e.target.value)}
              placeholder="/* 输入 CSS 覆盖日历样式... */"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
            <div className="calendar-theme-css-actions">
              <CSSSchemeBar
                target="calendar"
                currentCSS={editingCss}
                onLoad={setEditingCss}
                btnStyle={{
                  width: 30,
                  height: 30,
                  border: "none",
                  background: "var(--c-calendar-surface)",
                  color: "var(--c-calendar-ink)",
                }}
                modalVars={{
                  panel: "var(--c-calendar-bg)",
                  border: "var(--c-calendar-surface-2)",
                  text: "var(--c-calendar-ink)",
                  textDim: "var(--c-calendar-sub)",
                  input: "var(--c-calendar-surface)",
                  inputBorder: "var(--c-calendar-surface-2)",
                  accent: "var(--c-calendar-today)",
                }}
              />
              <button type="button" className="calendar-block-btn" data-variant="ghost" onClick={() => setEditingCss(CALENDAR_CSS_EXAMPLE)}>示例</button>
              <button type="button" className="calendar-block-btn" data-variant="ghost" onClick={() => setEditingCss("")}>清空</button>
              <button type="button" className="calendar-block-btn" data-variant="primary" onClick={handleApplyCalendarCss}>应用</button>
            </div>
          </div>
        </div>
      )}

      {showSettingsPage && (
        <CalendarSettingsPage
          config={config}
          onChange={(next) => {
            setConfig(next);
            saveCalendarConfig(next);
          }}
          onBack={() => setShowSettingsPage(false)}
          initialSection={settingsSection}
          periodSection={(
            <MenstrualSettingsSection
              config={menstrualConfig}
              records={menstrualRecords}
              onConfigChange={setMenstrualConfig}
              onRecordsChange={setMenstrualRecords}
              onNotice={onNotice}
            />
          )}
        />
      )}

      {showDaysPanel && (
        <div className="modal-overlay calendar-edit-modal-overlay" onClick={() => setShowDaysPanel(false)}>
          <div className="calendar-edit-modal calendar-days-modal" onClick={e => e.stopPropagation()}>
            <div className="calendar-theme-modal-head">
              <strong>每页天数</strong>
              <button type="button" onClick={() => setShowDaysPanel(false)} className="calendar-icon-btn" aria-label="关闭">
                <X size={16} />
              </button>
            </div>
            <div className="calendar-days-options">
              {CALENDAR_DAYS_PER_PAGE_OPTIONS.map(n => (
                <button
                  key={n}
                  type="button"
                  className="calendar-days-option"
                  data-active={config.daysPerPage === n ? "true" : undefined}
                  onClick={() => {
                    const nextConfig = { ...config, daysPerPage: n };
                    setConfig(nextConfig);
                    saveCalendarConfig(nextConfig);
                    setShowDaysPanel(false);
                  }}
                >
                  <b>{n}</b>
                  <span>{n === 1 ? "单日" : `${n} 天`}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {editingItem && (
        <CalendarEventEditModal
          draft={editingItem}
          withUserExtras={selectedOwner?.ownerType === "user"}
          onChange={next => setEditingItem(prev => (prev ? { ...prev, ...next } : next))}
          onSave={handleSaveDraft}
          onDelete={handleDeleteRequest}
          onClose={() => setEditingItem(null)}
        />
      )}

      {askSeriesScope && editingItem ? (
        <CalendarSeriesSaveChoice
          onCurrent={() => saveSingle(editingItem, true)}
          onAll={() => saveWholeSeries(editingItem)}
          close={() => setAskSeriesScope(false)}
        />
      ) : null}

      {askDeleteScope && editingItem ? (
        <CalendarSeriesDeleteChoice
          onCurrent={handleDeleteItem}
          onFollowing={() => deleteSeries(editingItem, true)}
          onAll={() => deleteSeries(editingItem, false)}
          close={() => setAskDeleteScope(false)}
        />
      ) : null}

      {showGenerateConfirm && selectedOwner && (
        <div className="modal-overlay calendar-edit-modal-overlay" onClick={() => setShowGenerateConfirm(false)}>
          <div className="calendar-edit-modal calendar-confirm-dialog" onClick={e => e.stopPropagation()}>
            <Wand2 size={26} className="calendar-confirm-icon" />
            <div className="calendar-confirm-title">确认生成日程？</div>
            <div className="calendar-confirm-desc">
              将为 <strong>{selectedOwner.name}</strong> 生成一周日程并覆盖当前已有 AI 安排（手动添加的保留）
            </div>
            <div className="calendar-confirm-footer">
              <button type="button" className="calendar-block-btn" data-variant="ghost" onClick={() => setShowGenerateConfirm(false)}>取消</button>
              <button
                type="button"
                className="calendar-block-btn"
                data-variant="primary"
                data-loading={isGenerating ? "true" : undefined}
                onClick={handleGenerate}
                disabled={isGenerating}
                aria-busy={isGenerating}
              >
                {isGenerating ? "生成中…" : "确认"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showAutoConfirm && selectedOwner && (
        <div className="modal-overlay calendar-edit-modal-overlay" onClick={() => setShowAutoConfirm(false)}>
          <div className="calendar-edit-modal calendar-confirm-dialog" onClick={e => e.stopPropagation()}>
            <Bot size={26} className="calendar-confirm-icon" />
            <div className="calendar-confirm-title">
              {autoGenerateEnabled ? "关闭自动生成？" : "开启自动生成？"}
            </div>
            <div className="calendar-confirm-desc">
              {autoGenerateEnabled
                ? "关闭后将不再自动为角色生成每周日程"
                : <>每周将自动为 <strong>{selectedOwner.name}</strong> 生成日程安排</>}
            </div>
            <div className="calendar-confirm-footer">
              <button type="button" className="calendar-block-btn" data-variant="ghost" onClick={() => setShowAutoConfirm(false)}>取消</button>
              <button
                type="button"
                className="calendar-block-btn"
                data-variant="primary"
                onClick={() => {
                  const next = !autoGenerateEnabled;
                  const nextConfig = { ...config, autoGenerateEnabled: next };
                  setConfig(nextConfig);
                  saveCalendarConfig(nextConfig);
                  setShowAutoConfirm(false);
                  onNotice?.(next ? "已开启每周自动生成" : "已关闭每周自动生成");
                }}
              >
                确认
              </button>
            </div>
          </div>
        </div>
      )}

      {toolView ? <CalendarToolModal view={toolView} nav={toolNav} characters={accessCharacters} /> : null}
      {confirmRequest ? <CalendarConfirmSheet request={confirmRequest} close={() => setConfirmRequest(null)} /> : null}
    </div>
  );
}
