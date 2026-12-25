// lib/chat-storage.ts

import {
    chatDb,
    initChatDb,
    dbPutMessage, dbDeleteMessage, dbDeleteMessagesBySession, dbDeleteMessagesByIds,
    dbPutMessages, dbPutSessions, dbPutContacts, dbDeleteSession,
    dbReplaceContacts, dbReplaceSessions,
} from "./chat-db";
import { resolveUserIdentity } from "./settings-storage";
import { loadCharacters } from "./character-storage";
import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import { emitChatPluginEvent, runChatPluginTransformSync } from "./chat-plugin-hooks";
import { parseAIResponse } from "./rich-message-parser";
import { formatRichMediaForHistory } from "./llm-prompt-assembler";
import { isUserReactionNotice, stripEmojiVariation } from "./chat-reactions";
import { findRetractTarget, formatRetractTag, isLatestRetractQuote, type PendingRetract } from "./chat-retract";
import { extractTextToolDirectiveText } from "./text-tool-protocol";

export const DEFAULT_VISION_IMAGE_PROMPT_LIMIT = 1;
export const MAX_VISION_IMAGE_PROMPT_LIMIT = 20;
export const CHAT_INITIAL_VISIBLE_MESSAGE_COUNT = 50;
export const CHAT_LOAD_MORE_MESSAGE_COUNT = 30;

export function normalizeVisionImagePromptLimit(value: unknown): number {
    if (value === undefined || value === null || value === "") return DEFAULT_VISION_IMAGE_PROMPT_LIMIT;
    const parsed = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(parsed)) return DEFAULT_VISION_IMAGE_PROMPT_LIMIT;
    return Math.max(0, Math.min(MAX_VISION_IMAGE_PROMPT_LIMIT, Math.floor(parsed)));
}

export type ChatContact = {
    id: string; // unique contact id
    characterId: string; // links to global character in character-storage.ts
    nickname?: string;
    addedAt: string; // ISO date
};

export type ChatSession = {
    id: string;
    contactId: string;
    lastMessageId?: string;
    lastMessagePreview?: string;
    unreadCount: number;
    updatedAt: string; // ISO date
    isPinned: boolean;
    backgroundImage?: string; // Add support for custom background
    autoReplied?: boolean; // Whether the initial greeting auto-reply has been triggered
    alias?: string;
    /**
     * 只在这个聊天里用的头像（和备注一样只管这个聊天）："self" 是用户，其余是角色 id。
     * 群聊里 "group" 是群头像。值是聊天图片库的 id（chat-asset-storage），没有就用档案 / 身份里的头像。
     */
    avatarOverrides?: Record<string, string>;
    videoBackground?: string;
    voiceBackground?: string;
    isBlacklisted?: boolean;
    customCSS?: string;
    isMuted?: boolean;
    bilingualTranslationEnabled?: boolean;
    collapseBilingualTranslation?: boolean;
    /** 丢弃角色输出的无效表情包（名称不在角色表情包与内置表情中时直接滤除该消息） */
    discardInvalidStickers?: boolean;
    /** 灰色系统提示（拍一拍、转账、改日历……）里对方的名字显示成备注；默认关 = 显示大名。只改显示，存的和进提示词的还是大名 */
    sysNoticeUseAlias?: boolean;
    /** 我的网名：这个聊天里显示的我的名字（引用里的 @名字、美化主题的「名字 时间」）；空 = 用户人设的名字。只改显示 */
    userNickname?: string;
    /** 语音条单击转文字：开了 = 单击显示文字、长按菜单里播放；默认关 = 单击播放、长按菜单里转文字 */
    voiceTapToText?: boolean;
    /** 快捷回应：双击角色消息时出现的三个表情；空 = 💗❕💦 */
    quickReactions?: string[];
    /** 角色能贴的表情（不限数量，和快捷回应分开）；空 = 💗❕💦 */
    charReactions?: string[];
    /** 回应小方框里显示数量（💗 1）；默认不显示 */
    showReactionCount?: boolean;
    bilingualTranslationPrompt?: string;
    offlineBilingualTranslationPrompt?: string;
    nativeExpandedToolSourceIds?: string[];
    visionImagePromptLimit?: number;
    /** 流式生成（线上）：开启后该会话的线上 AI 回复边生成边显示（默认关，保持原整段请求行为） */
    streamOnline?: boolean;
    /** 流式生成（线下）：开启后该会话的线下 AI 回复边生成边显示（默认关，保持原整段请求行为） */
    streamOffline?: boolean;
    /**
     * 线下摘要自动补提：模型没写 <summary> 时再发一次小请求让它补。默认开；
     * 关掉就只调一次 API，那一轮没摘要（不进短期记忆的事件流）。按次计费的接口想省一半调用时关它。
     */
    offlineSummaryRetry?: boolean;
    // Group chat fields
    isGroup?: boolean;
    groupName?: string;
    participantIds?: string[]; // characterId array
    /** 角色在这个群里的昵称（角色 id → 昵称）；我的昵称是 userNickname / userIdentityNicknames */
    groupNicknames?: Record<string, string>;
    /** 这个群单独选的 API（整个群一起用一个）；空 = 全局默认 */
    groupApiConfigId?: string;
    groupVideoBackgrounds?: Record<string, string>; // characterId|"self" → image ID
    // Group admin fields ("self" = the user)
    groupOwnerId?: string; // "self" | characterId; legacy groups default to "self", spectator groups to first member
    groupAdminIds?: string[]; // characterId | "self"
    groupMutes?: Record<string, string>; // (characterId | "self") → mute expiry ISO
    allowAdminActionsOnUser?: boolean; // characters may kick/mute the user (default off)
    isSpectator?: boolean; // 围观群：用户不在群内，只能生成/线下
    /** 双 user 群：我在群里用的身份（面具 id），按建群时选的顺序，第一个是主身份。空 = 老群，照旧用绑定的人设 */
    userIdentityIds?: string[];
    /** 现在以哪个身份发言（userIdentityIds 里的一个）；空 = 第一个 */
    activeUserIdentityId?: string;
    /** 主身份以外每个身份在群里的昵称（只改显示）；主身份的昵称还是 userNickname */
    userIdentityNicknames?: Record<string, string>;
};

export type ChatMessageStatus = "sending" | "sent" | "read" | "failed";
export type ChatMessageRole = "user" | "assistant" | "system" | "tool";

export type StateValue = { name: string; value: number };
export type NativeToolCallRecord = { id: string; name: string; args: Record<string, unknown>; thoughtSignature?: string };
export type NativeToolResultRecord = { toolCallId: string; name: string; content: string };

export type ChatMessage = {
    id: string;
    sessionId: string;
    role: ChatMessageRole;
    content: string;
    status: ChatMessageStatus;
    createdAt: string; // ISO date
    order?: number; // Stable per-session display order
    responseBatchId?: string; // Assistant raw-response batch id
    rawResponseText?: string; // Assistant raw response before parsing/splitting
    responseRoundId?: string; // Group-chat whole-round id shared across all bubbles in one assistant turn
    toolExecutionId?: string; // Links visible tool attachments to their persisted tool result
    editableResponseText?: string; // Processed text shown in the reply editor
    isRetracted?: boolean;
    /** 撤回了但还能点开看，两边都看得到原文；没有这个就是彻底撤回（见 chat-retract） */
    retractOpen?: boolean;
    /** 角色自己撤回的：哪次回复里写的 [撤回:原文]（单聊 = 那次的 responseBatchId，群聊 = responseRoundId），删掉 / 重说那次回复就还原 */
    retractBatchId?: string;
    /** 角色自己撤回的：标签里写的原文，编辑回复时拼回去 */
    retractQuote?: string;
    /** {{user}} 给这条（角色的）消息贴的表情 */
    userReaction?: string;
    userThought?: string; // {{user}}思维链：这条消息没说出口的想法
    userThoughtSeen?: boolean; // 角色看没看；没看的不进提示词和记忆
    /** 聊天番外的指令卡（mediaType 是 system_instruction）：这一篇的标题、开关和模型原文 */
    fanwai?: {
        title?: string;
        includeMain: boolean;
        includePrevious: boolean;
        raw?: string;
    };
    mediaType?: "image" | "audio" | "video"
        | "red_packet" | "transfer" | "location"
        | "poke" | "sticker" | "quote" | "dice"
        | "reaction" // 角色给 {{user}} 某条消息贴的表情（显示成灰色系统提示）
        | "avatar_change" // 角色在回复里写 [换头像]，把 {{user}} 最近发的照片换成这个聊天里 TA 的头像（灰色系统提示）
        | "voice_call" | "video_call"
        | "accept_red_packet" | "decline_red_packet" | "accept_transfer" | "decline_transfer"
        | "payment_request" | "accept_payment_request" | "decline_payment_request"
        | "music" | "music_share" | "music_notify" | "music_not_found"
        | "xiaohongshu_note_share"
        | "gift"
        | "contact_card"
        | "app_card"
        | "tool_notice"
        | "tool_call"
        | "tool_result"
        | "memory_write_request"
        | "reading_discuss"
        | "system_instruction"
        | "group_admin_notice"
        | "media_file"
        | `plugin:${string}`; // 聊天插件自定义消息类型（由注册该 kind 的插件渲染气泡）
    /** screen_chat：屏幕速聊发截屏时那行灰字（lib/reality-bridge/engine） */
    origin?: "chat" | "reading_discuss" | "custom_app" | "custom_app_background" | "screen_chat";
    mediaUrl?: string;
    mediaData?: {
        amount?: number;          // 红包/转账金额
        count?: number;           // 红包个数
        label?: string;           // 红包留言/转账备注/照片描述/位置名/表情名
        status?: "pending" | "opened" | "received" | "declined" | "paid" | "canceled";  // 红包/转账/代付状态
        quoteMessageId?: string;  // 引用消息 ID
        quotePreview?: string;    // 引用消息预览文本
        quoteRole?: ChatMessageRole; // 引用消息的 role
        quoteCharacterId?: string; // 群聊：引用的是哪个角色的消息（原消息删了也知道是谁）
        stickerUrl?: string;      // 表情包图片路径
        diceFace?: number;        // 骰子点数（1-6），气泡翻滚后定格并与全屏动效一致
        pokeSender?: string;      // 拍一拍发起人名字
        pokeTarget?: string;      // 拍一拍目标名字
        reactionEmoji?: string;   // 回应：贴的表情
        reactionPreview?: string; // 回应：模型写的原文片段（用来找是哪条）
        reactionTargetId?: string;// 回应：被回应的消息 ID（落库时算好；没有就按原文找）
        reactionBy?: string;      // 回应：谁贴的（显示名）
        avatarBy?: string;        // 换头像：谁换的（显示名）
        avatarKey?: string;       // 换头像：换的是 avatarOverrides 里哪个 key（角色 id）
        avatarRef?: string;       // 换头像：换上的那张（chatmsg:照片消息id，裁好存进图片库后换成图片库 id）
        avatarPrevRef?: string;   // 换头像：换之前这个聊天里 TA 的头像（没有 = 用档案头像）；删掉这条提示时换回去
        avatarSourceId?: string;  // 换头像：用的是哪条 {{user}} 发的照片
        contactCardName?: string; // 名片被推荐人名字（渲染时按推荐人同世界实时解析，未建档也可成卡）
        senderName?: string;      // 转账发起人显示名（群聊）
        recipientId?: string;     // 转账收款人角色 ID
        recipientName?: string;   // 转账收款人显示名；{{user}} 贴表情的提示里 = 被回应的人
        claimedBy?: string[];     // 群红包已领取人名列表
        claimedAmounts?: Record<string, number>; // 拼手气红包：每人领取金额
        walletTransactionId?: string; // 发送红包/转账时扣款流水
        walletRefundTransactionId?: string; // 被拒收/退回时退款流水
        walletDepositTransactionId?: string; // 领取红包/转账时入账流水
        shoppingGiftId?: string; // 购物订单中的可送礼物实例 ID
        giftOrderId?: string;    // 礼物来源订单 ID
        giftItemId?: string;     // 礼物来源商品 ID
        giftName?: string;       // 礼物商品名
        giftMerchantLabel?: string; // 礼物来源商家
        giftPriceLabel?: string; // 礼物商品价格
        giftPreviewIcon?: string;// 礼物展示图标
        giftTone?: "ivory" | "mist" | "blush" | "graphite";
        giftDeliveredAt?: string;// 到货时间
        giftSentAt?: string;     // 送出时间
        paymentRequestId?: string; // 代付请求 ID
        shoppingOrderId?: string;  // 代付关联购物订单 ID
        paymentRequestAmountLabel?: string; // 代付金额展示
        paymentRequestItemsText?: string;   // AI 输出的代付商品文本
        paymentRequestItems?: Array<{
            title: string;
            detail: string;
            priceLabel: string;
            quantityLabel: string;
        }>;
        paymentRequestSummary?: string;
        paymentRequesterId?: string;
        paymentRequesterName?: string;
        paymentPayerId?: string;
        paymentPayerName?: string;
        paymentRequestedAt?: string;
        paymentResolvedAt?: string;
        paymentWalletTransactionId?: string;
        blackMarketTheaterLocalId?: string;
        blackMarketTheaterTemplateId?: string;
        blackMarketTheaterTitle?: string;
        blackMarketTheaterCodeName?: string;
        blackMarketTheaterRarity?: string;
        blackMarketTheaterSynopsis?: string;
        blackMarketTheaterGlyph?: string;
        blackMarketTheaterStartedAt?: string;
        claimer?: string;         // 领取/接受动作的执行人名
        owner?: string;           // 领取/接受动作的目标人名（谁发的红包/转账）
        adminAction?: "transfer_owner" | "set_admin" | "unset_admin" | "kick" | "invite" | "mute" | "unmute"; // 群管理操作类型
        adminActorName?: string;  // 群管理操作执行人显示名
        adminTargetName?: string; // 群管理操作目标显示名
        adminMuteMinutes?: number;// 禁言时长（分钟）
        musicTitle?: string;      // 音乐标题
        musicArtist?: string;     // 音乐歌手
        xiaohongshuAuthor?: string;       // 小红书分享作者
        xiaohongshuTitle?: string;        // 小红书分享标题
        xiaohongshuBody?: string;         // 小红书分享正文
        xiaohongshuDescription?: string;  // 小红书分享图片/视频描述
        xiaohongshuNoteType?: "post" | "video";
        xiaohongshuTags?: string[];
        xiaohongshuImageAssetId?: string;
        xiaohongshuCoverIcon?: string;
        xiaohongshuTone?: string;
        callDuration?: string;    // 通话时长（如 05:23）
        voiceDuration?: number;   // 语音条时长（秒）
        synthesizedFromText?: string; // 语音条当前音频对应的合成文本
        memoryContent?: string;   // 记忆写入内容
        memoryReason?: string;    // 记忆写入原因
        memoryImportance?: number;// 记忆写入重要性
        memoryRequestStatus?: "pending" | "approved" | "ignored";
        fileType?: "audio" | "image" | "video" | "file";
        fileName?: string;
        fileDuration?: number;
        useReferenceImage?: boolean; // AI photo tag: whether to send the character reference image to the generator
        imageGenerationMediaRef?: string;
        imageGenerationPrompt?: string;
        imageGenerationUsedReference?: boolean;
        imageGenerationStatus?: "pending" | "failed" | "generated";
        imageGenerationError?: string;
        mediaCompressedAt?: string;
        mediaCleanedAt?: string;
        readingBookTitle?: string; // 阅读讨论所属书名，用于 prompt 短期记忆边界
        appId?: string;
        appName?: string;
        appCardTitle?: string;
        appCardBody?: string;
        appCardSummary?: string;
        appCardTone?: string;
        appCardLayout?: Record<string, unknown>;
        appDirectiveId?: string;
        appDirectiveLabel?: string;
        appDirectiveArgs?: string[];
        appDirectiveRaw?: string;
        appSceneId?: string;
        appSceneTag?: string;
        appTags?: string[];
        appHistoryText?: string;
        appHistoryRole?: ChatMessageRole;
    };
    isTyping?: boolean; // temporary flag for UI rendering
    statusPanel?: string; // AI display-only status content from [状态栏] tags
    statusRegionMode?: "custom"; // 该消息生成时会话处于自定义状态栏模式（缺省=原生渲染）
    innerMonologue?: string; // AI inner monologue content from [内心] tags
    reasoningText?: string; // 模型思维链（reasoning/CoT）内容，挂在回复批次的第一条气泡上
    stateValues?: StateValue[]; // parsed character state values from inner monologue
    // 本轮回复实际输出的状态值（未合并历史）。undefined = 旧数据（渲染时回退到 stateValues）；
    // [] = 本轮明确没输出（内心卡片不显示状态面板）。stateValues 仍存合并快照供状态链读取。
    freshStateValues?: StateValue[];
    followUpIndex?: number; // which follow-up round produced this message (1 = first follow-up)
    nativeToolCalls?: NativeToolCallRecord[]; // assistant native function/tool calls for prompt replay
    nativeToolResult?: NativeToolResultRecord; // tool result paired with an assistant native tool call
    nativeToolReasoning?: string; // provider reasoning content required by some tool APIs
    nativeToolOpenRouterReasoningDetails?: unknown[]; // OpenRouter provider-private reasoning state for tool replay
    cloudSync?: {
        source: "weixin-cloud";
        botId?: string;
        externalId?: string;
        direction?: "inbound" | "outbound" | "local";
        syncedAt?: string;
        /** 云端主动回复对应的本地触发消息，用于跨时钟因果排序。 */
        replyAfterLocalMessageId?: string;
    };
    // Group chat fields
    senderCharacterId?: string; // which character sent this assistant message in a group chat
    senderName?: string; // cached display name to avoid repeated lookups
    senderIdentityId?: string; // 双 user 群：{{user}} 这条是哪个身份（面具 id）发的；没有 = 主身份
};

export type ChatAppSettings = {
    globalAppBackground?: string; // base64 or URL
    timeAware?: boolean; // When true, inject timestamps into prompt so AI knows message timing (default: true)
    promptViewerEnabled?: boolean; // When true, show the floating prompt viewer entry
    quickActionEnabled?: boolean; // When true, show the floating quick action entry
    browserNotificationsEnabled?: boolean; // When true, send browser Notification API alerts when page is hidden
    enterToSendEnabled?: boolean; // When true, Enter sends chat input and Shift+Enter inserts a newline
    callVibrationEnabled?: boolean; // 语音/视频来电等待接听时循环振动（默认开；iOS 网页不支持振动则无效果）
    maxToolRounds?: number; // 单条消息的工具循环轮数上限（默认 5；每轮=一次模型请求，轮内调用条数不限）
    floatingDockEnabled?: boolean; // 悬浮球贴边半隐藏收拢模式（默认关）
};

/** 单条消息工具循环轮数上限（默认 5，夹在 1–20 之间） */
export function getMaxToolRounds(): number {
    const raw = loadChatAppSettings().maxToolRounds;
    if (typeof raw !== "number" || !Number.isFinite(raw)) return 5;
    return Math.max(1, Math.min(20, Math.round(raw)));
}

/** 会话是否开启线上流式生成（默认关；按会话独立控制，单聊/群聊都生效） */
export function isSessionStreamingEnabled(session: Pick<ChatSession, "streamOnline" | "streamOffline"> | null | undefined, online: boolean): boolean {
    if (!session) return false;
    return online ? session.streamOnline === true : session.streamOffline === true;
}

export const CHAT_APP_SETTINGS_UPDATED_EVENT = "chat-app-settings-updated";
export const CHAT_MESSAGE_PUSHED_EVENT = "chat-message-pushed";
export const CHAT_MESSAGES_DELETED_EVENT = "chat-messages-deleted";
export const CHAT_REQUEST_REPLY_EVENT = "chat-request-reply";
/** 长按编辑整批回复后重建消息：携带新消息与编辑后的原文，供云同步回写。 */
export const CHAT_RESPONSE_BATCH_REPLACED_EVENT = "chat-response-batch-replaced";

// ── Media Preview Map ─────────────────────────
const MEDIA_PREVIEW_MAP: Record<string, string> = {
    image: "[图片]", audio: "[语音]", video: "[视频]",
    red_packet: "[红包]", transfer: "[转账]", location: "[位置]",
    poke: "[拍了拍你]", sticker: "[表情]", quote: "[引用]", dice: "[掷骰子]",
    reaction: "[回应]",
    gift: "[礼物]",
    contact_card: "[名片]",
    payment_request: "[代付请求]",
    music: "[音乐]",
    music_share: "[音乐分享]",
    xiaohongshu_note_share: "[小红书分享]",
    app_card: "[应用卡片]",
    tool_notice: "[执行动作]",
    system_instruction: "[系统指令]",
    media_file: "[文件]",
};

export function isReadingDiscussMessage(msg: Pick<ChatMessage, "origin" | "mediaType">): boolean {
    return msg.origin === "reading_discuss" || msg.mediaType === "reading_discuss";
}

export function isSystemInstructionMessage(msg: Pick<ChatMessage, "role" | "mediaType">): boolean {
    return msg.role === "system" && msg.mediaType === "system_instruction";
}

/** 屏幕速聊发截屏时那行灰字：存的是人设名字（进提示词用），显示时 {{user}} 那里换成这个聊天的「我的网名」 */
export function isScreenChatNotice(msg: Pick<ChatMessage, "origin" | "mediaType">): boolean {
    return msg.origin === "screen_chat" && msg.mediaType === "group_admin_notice";
}

export function formatScreenChatNotice(userName: string, charName: string): string {
    return `${userName}通过悬浮球将当前界面发给${charName}`;
}

export function getChatMessagePreview(msg: ChatMessage): string {
    if (isReadingDiscussMessage(msg)) return "";

    const userName = (() => { try { return resolveUserIdentity()?.name; } catch { return undefined; } })();
    const toYou = (text: string) => userName ? text.replace(new RegExp(userName, "g"), "你") : text;

    // Retracted: "你/对方撤回了一条消息"
    if (msg.isRetracted) return (msg.role === "user" ? "你" : "对方") + "撤回了一条消息";

    if (msg.mediaType === "tool_result" || msg.mediaType === "tool_call") return "";
    if (msg.mediaType === "quote" && msg.content) return msg.content;
    if (msg.mediaType === "music_notify") return msg.content;
    if (msg.mediaType === "memory_write_request") {
        const status = msg.mediaData?.memoryRequestStatus;
        if (status === "approved") return "[已写入长期记忆]";
        if (status === "ignored") return "[已忽略记忆写入]";
        return "[记忆写入申请]";
    }
    if (isSystemInstructionMessage(msg)) {
        const content = msg.content.trim();
        return content ? `[系统指令] ${content}` : "[系统指令]";
    }

    if (isScreenChatNotice(msg)) {
        const nickname = _sessionsCache.find(s => s.id === msg.sessionId)?.userNickname?.trim();
        const at = msg.content.indexOf("通过悬浮球");
        return nickname && at >= 0 ? nickname + msg.content.slice(at) : msg.content;
    }

    // Action notifications: show natural language with user name → "你"
    if (msg.mediaType === "accept_red_packet" || msg.mediaType === "decline_red_packet"
        || msg.mediaType === "accept_transfer" || msg.mediaType === "decline_transfer"
        || msg.mediaType === "accept_payment_request" || msg.mediaType === "decline_payment_request"
        || msg.mediaType === "group_admin_notice") {
        return toYou(msg.content);
    }

    // Call messages: stored as assistant/user role, detect by content
    const callInit = msg.content?.match(/\[我向(.+?)发起了((?:语音|视频)通话)\]/);
    if (callInit) {
        if (msg.role === "user") return `你向${callInit[1]}发起了${callInit[2]}`;
        const sess = _sessionsCache.find(s => s.id === msg.sessionId);
        const charName = msg.senderName || (!sess?.isGroup
            ? loadCharacters().find(c => c.id === sess?.contactId)?.name
            : undefined);
        if (sess?.isGroup || callInit[1] === "群聊") {
            return `${charName || "对方"}向群聊发起了${callInit[2]}`;
        }
        return `${charName || "对方"}向你发起了${callInit[2]}`;
    }
    const callHangup = msg.content?.match(/\[我挂断了((?:群?(?:语音|视频))通话)\]/);
    if (callHangup) {
        const dur = msg.mediaData?.callDuration;
        return dur ? `${callHangup[1]} ${dur}` : callHangup[1];
    }
    const callReject = msg.content?.match(/\[我拒绝了((?:群?(?:语音|视频))通话)\]/);
    if (callReject) return `你拒绝了${callReject[1]}`;
    const callCancel = msg.content?.match(/\[我取消了((?:群?(?:语音|视频))通话)\]/);
    if (callCancel) return `你取消了${callCancel[1]}`;

    if (msg.mediaType === "avatar_change") {
        const sess = _sessionsCache.find(s => s.id === msg.sessionId);
        const nickname = sess?.isGroup && msg.senderCharacterId ? sess.groupNicknames?.[msg.senderCharacterId] : "";
        const who = nickname || msg.mediaData?.avatarBy || msg.senderName || (!sess?.isGroup
            ? loadCharacters().find(c => c.id === sess?.contactId)?.name
            : undefined) || "对方";
        return `${who}更换了头像`;
    }
    if (msg.mediaType === "reaction" && msg.mediaData?.reactionEmoji) {
        if (isUserReactionNotice(msg)) return `你回应了${msg.mediaData.recipientName || "对方"}的消息：${msg.mediaData.reactionEmoji}`;
        const sess = _sessionsCache.find(s => s.id === msg.sessionId);
        const nickname = sess?.isGroup && msg.senderCharacterId ? sess.groupNicknames?.[msg.senderCharacterId] : "";
        const reactor = nickname || msg.mediaData.reactionBy || msg.senderName || (!sess?.isGroup
            ? loadCharacters().find(c => c.id === sess?.contactId)?.name
            : undefined) || "对方";
        return `${reactor}回应了你的消息：${msg.mediaData.reactionEmoji}`;
    }

    // Poke: "你 拍了拍 XX" / "XX 拍了拍 你" (no brackets, user name → "你")
    if (msg.mediaType === "poke") {
        const sender = msg.mediaData?.pokeSender || (msg.role === "user" ? "你" : "对方");
        const target = msg.mediaData?.pokeTarget || (msg.role === "user" ? "对方" : "你");
        const dSender = (userName && sender === userName) ? "你" : sender;
        const dTarget = (userName && target === userName) ? "你" : target;
        return `${dSender} 拍了拍 ${dTarget}`;
    }
    if (msg.mediaType === "media_file" && msg.mediaData?.fileType === "image") {
        return msg.mediaData.label ? `[图片] ${msg.mediaData.label}` : "[图片]";
    }
    if (msg.mediaType === "image") {
        const label = msg.mediaData?.label?.trim();
        return label ? `[图片] ${label}` : "[图片]";
    }
    if (msg.mediaType === "app_card") {
        const appName = msg.mediaData?.appName || "APP";
        const title = msg.mediaData?.appCardTitle || msg.mediaData?.appCardSummary || msg.content;
        return title ? `[${appName}] ${title}` : `[${appName}]`;
    }

    if (msg.mediaType) return MEDIA_PREVIEW_MAP[msg.mediaType] || `[${msg.mediaType}]`;

    // Silent thought/status: empty content + folded panel → "♥"
    if (!msg.content.trim() && (msg.innerMonologue || msg.statusPanel || msg.reasoningText) && msg.role === "assistant") return "♥";

    // System messages: call messages → clean format, others → user name → "你"
    if (msg.role === "system") {
        const c = msg.content;
        // Call initiation: [我向XX发起了语音通话] → 你/对方发起了语音通话
        const initiate = c.match(/\[我向(.+?)发起了((?:语音|视频)通话)\]/);
        if (initiate) {
            const target = initiate[1];
            if (userName && target === userName) return `对方发起了${initiate[2]}`;
            return `你发起了${initiate[2]}`;
        }
        // Follow-up AI initiated: [我发起了语音通话] → 对方发起了语音通话
        const initNoTarget = c.match(/\[我发起了((?:语音|视频)通话)\]/);
        if (initNoTarget) return `对方发起了${initNoTarget[1]}`;
        // Hangup: [我挂断了语音通话] → 语音通话 05:23 (duration from mediaData or legacy content)
        const hangup = c.match(/\[我挂断了(群?(?:语音|视频)通话)\](?:\(时长\s*(\d+:\d+)\))?/);
        if (hangup) {
            const dur = msg.mediaData?.callDuration || hangup[2];
            return dur ? `${hangup[1]} ${dur}` : hangup[1];
        }
        // Reject: [我拒绝了语音通话] → 你拒绝了语音通话
        const reject = c.match(/\[我拒绝了(群?(?:语音|视频)通话)\]/);
        if (reject) return `你拒绝了${reject[1]}`;
        // Cancel: [我取消了语音通话] → 你取消了语音通话
        const cancel = c.match(/\[我取消了(群?(?:语音|视频)通话)\]/);
        if (cancel) return `你取消了${cancel[1]}`;
        // Other system messages: user name → "你"
        return toYou(c);
    }

    return msg.content;
}

function hasPreviewText(text: string | undefined): boolean {
    return !!text?.trim();
}

function isSessionPreviewCandidate(msg: ChatMessage): boolean {
    if (isReadingDiscussMessage(msg)) return false;
    if (msg.mediaType === "tool_result" || msg.mediaType === "tool_call") return false;
    if (msg.mediaType === "tool_notice") return false;
    if (msg.mediaType === "memory_write_request") return false;
    if (msg.role === "tool") return false;
    if (msg.nativeToolCalls?.length && !hasPreviewText(msg.content)) return false;

    if (msg.isRetracted) return true;
    if (msg.mediaType) return true;
    if (hasPreviewText(msg.content)) return true;
    if (hasPreviewText(msg.statusPanel) || hasPreviewText(msg.innerMonologue) || hasPreviewText(msg.reasoningText)) return true;

    return false;
}

function getStableMessageOrder(msg: ChatMessage): number | null {
    return typeof msg.order === "number" && Number.isFinite(msg.order) ? msg.order : null;
}

// createdAt 是 ISO 字符串，new Date() 解析单次几千纳秒。排序时每条消息会被
// 比较 O(log n) 次，几千条消息就是十几万次重复解析——全在主线程同步跑。
// 同一个字符串解析结果必然相同，直接按字符串缓存。
const _messageTimeCache = new Map<string, number>();
const MESSAGE_TIME_CACHE_LIMIT = 20000;

function getMessageTimeValue(msg: Pick<ChatMessage, "createdAt">): number {
    const raw = msg.createdAt;
    if (!raw) return 0;
    const cached = _messageTimeCache.get(raw);
    if (cached !== undefined) return cached;
    const parsed = new Date(raw).getTime();
    const value = Number.isFinite(parsed) ? parsed : 0;
    if (_messageTimeCache.size >= MESSAGE_TIME_CACHE_LIMIT) _messageTimeCache.clear();
    _messageTimeCache.set(raw, value);
    return value;
}

export function compareChatMessages(a: ChatMessage, b: ChatMessage): number {
    const aOrder = getStableMessageOrder(a);
    const bOrder = getStableMessageOrder(b);
    if (aOrder !== null && bOrder !== null && aOrder !== bOrder) {
        return aOrder - bOrder;
    }

    const timeDiff = getMessageTimeValue(a) - getMessageTimeValue(b);
    if (timeDiff !== 0) return timeDiff;

    if (aOrder !== null && bOrder === null) return -1;
    if (aOrder === null && bOrder !== null) return 1;
    return a.id.localeCompare(b.id);
}

function getSortedSessionMessages(sessionId: string): ChatMessage[] {
    return _loadAllMessages()
        .filter(m => m.sessionId === sessionId)
        .sort(compareChatMessages);
}

function getNextMessageOrder(sessionId: string): number {
    let maxOrder = -1;
    for (const msg of _messagesCache) {
        if (msg.sessionId !== sessionId) continue;
        const order = getStableMessageOrder(msg);
        if (order !== null && order > maxOrder) maxOrder = order;
    }
    return maxOrder + 1;
}

function reindexSessionMessageOrders(sessionId: string): void {
    const ordered = getSortedSessionMessages(sessionId);
    const changed = new Map<string, ChatMessage>();

    ordered.forEach((msg, index) => {
        if (msg.order === index) return;
        changed.set(msg.id, { ...msg, order: index });
    });

    if (changed.size === 0) return;
    _messagesCache = _messagesCache.map(msg => changed.get(msg.id) || msg);
    dbPutMessages([...changed.values()]);
}

export function reindexSessionMessageOrdersByTime(sessionId: string): void {
    const ordered = _loadAllMessages()
        .filter(m => m.sessionId === sessionId)
        .sort((a, b) => {
            const timeDiff = getMessageTimeValue(a) - getMessageTimeValue(b);
            if (timeDiff !== 0) return timeDiff;
            return a.id.localeCompare(b.id);
        });
    const changed = new Map<string, ChatMessage>();

    ordered.forEach((msg, index) => {
        if (msg.order === index) return;
        changed.set(msg.id, { ...msg, order: index });
    });

    if (changed.size > 0) {
        _messagesCache = _messagesCache.map(msg => changed.get(msg.id) || msg);
        dbPutMessages([...changed.values()]);
    }

    const lastMsg = getLastVisibleSessionMessage(sessionId);
    const sessions = loadChatSessions();
    const sessIdx = sessions.findIndex(s => s.id === sessionId);
    if (sessIdx !== -1 && lastMsg) {
        sessions[sessIdx].lastMessageId = lastMsg.id;
        sessions[sessIdx].lastMessagePreview = getChatMessagePreview(lastMsg);
        sessions[sessIdx].updatedAt = lastMsg.createdAt;
        saveChatSessions(sessions);
    }
}

// 本函数被 refreshSessionPreviewMetadata 对「每个会话」调用一次，而后者又被
// loadChatSessions() 带进发消息路径。原实现先全量 filter+sort 再取最后一条——
// 为了拿一条消息排序整个会话，几十个会话叠加就是「发完消息卡几秒」的主要来源。
// 改为单次扫描取排序意义上的最大值，不建数组、不排序，结果与旧实现等价
// （旧实现返回的就是排序后最后一条可见消息）。
export function getLastVisibleSessionMessage(sessionId: string): ChatMessage | null {
    let best: ChatMessage | null = null;
    for (const msg of _messagesCache) {
        if (msg.sessionId !== sessionId) continue;
        if (!isSessionPreviewCandidate(msg)) continue;
        if (best === null || compareChatMessages(msg, best) > 0) best = msg;
    }
    return best;
}

// ── Storage Keys (settings & follow-up stay in localStorage) ──
const SETTINGS_KEY = "ai_phone_chat_settings_v1";
const DEFAULT_CHAT_APP_SETTINGS: ChatAppSettings = {
    timeAware: true,
    promptViewerEnabled: false,
    quickActionEnabled: false,
    enterToSendEnabled: false,
    floatingDockEnabled: false,
};

// ── In-Memory Caches (hydrated from IndexedDB on startup) ──────────
let _contactsCache: ChatContact[] = [];
let _sessionsCache: ChatSession[] = [];
let _messagesCache: ChatMessage[] = [];
let _hydrated = false;
let _hydratePromise: Promise<void> | null = null;

type NormalizedList<T> = { items: T[]; changed: boolean };
type NormalizedSessionList = NormalizedList<ChatSession> & { redirects: Map<string, string> };

function parseIsoTime(value: string | undefined): number {
    if (!value) return 0;
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
}

function isPreferredContact(candidate: ChatContact, current: ChatContact): boolean {
    const candidateTime = parseIsoTime(candidate.addedAt);
    const currentTime = parseIsoTime(current.addedAt);
    if (candidateTime !== currentTime) return candidateTime > currentTime;
    return candidate.id.localeCompare(current.id) > 0;
}

function normalizeChatContacts(contacts: ChatContact[]): NormalizedList<ChatContact> {
    const normalized: ChatContact[] = [];
    const indexByCharacter = new Map<string, number>();
    let changed = false;

    for (const contact of contacts) {
        const characterId = contact.characterId?.trim();
        if (!contact.id || !characterId) {
            changed = true;
            continue;
        }
        const item = characterId === contact.characterId ? contact : { ...contact, characterId };
        const existingIndex = indexByCharacter.get(characterId);
        if (existingIndex === undefined) {
            indexByCharacter.set(characterId, normalized.length);
            normalized.push(item);
            if (item !== contact) changed = true;
            continue;
        }

        changed = true;
        if (isPreferredContact(item, normalized[existingIndex])) {
            normalized[existingIndex] = item;
        }
    }

    return { items: normalized, changed };
}

function getSessionActivityTime(session: ChatSession): number {
    const lastVisible = getLastVisibleSessionMessage(session.id);
    return Math.max(parseIsoTime(lastVisible?.createdAt), parseIsoTime(session.updatedAt));
}

function isPreferredSession(candidate: ChatSession, current: ChatSession): boolean {
    const candidateActivity = getSessionActivityTime(candidate);
    const currentActivity = getSessionActivityTime(current);
    if (candidateActivity !== currentActivity) return candidateActivity > currentActivity;

    const candidateUpdated = parseIsoTime(candidate.updatedAt);
    const currentUpdated = parseIsoTime(current.updatedAt);
    if (candidateUpdated !== currentUpdated) return candidateUpdated > currentUpdated;

    return candidate.id.localeCompare(current.id) > 0;
}

function normalizeChatSessions(sessions: ChatSession[]): NormalizedSessionList {
    const byId = new Map<string, ChatSession>();
    const idOrder: string[] = [];
    const redirects = new Map<string, string>();
    let changed = false;

    for (const session of sessions) {
        const id = session.id?.trim();
        const contactId = session.contactId?.trim();
        if (!id || !contactId) {
            changed = true;
            continue;
        }
        const item = id === session.id && contactId === session.contactId
            ? session
            : { ...session, id, contactId };
        const existing = byId.get(id);
        if (!existing) {
            byId.set(id, item);
            idOrder.push(id);
            if (item !== session) changed = true;
            continue;
        }

        changed = true;
        if (isPreferredSession(item, existing)) {
            byId.set(id, item);
        }
    }

    const normalized: ChatSession[] = [];
    const privateIndexByContact = new Map<string, number>();

    for (const id of idOrder) {
        const session = byId.get(id);
        if (!session) continue;
        if (session.isGroup) {
            normalized.push(session);
            continue;
        }

        const existingIndex = privateIndexByContact.get(session.contactId);
        if (existingIndex === undefined) {
            privateIndexByContact.set(session.contactId, normalized.length);
            normalized.push(session);
            continue;
        }

        changed = true;
        if (isPreferredSession(session, normalized[existingIndex])) {
            const previous = normalized[existingIndex];
            if (previous.id !== session.id) redirects.set(previous.id, session.id);
            normalized[existingIndex] = session;
        } else if (session.id !== normalized[existingIndex].id) {
            redirects.set(session.id, normalized[existingIndex].id);
        }
    }

    return { items: normalized, changed, redirects };
}

// ── 用户主动删除的好友（墓碑）────────────────────────
// 删好友是「删联系人、留会话」——会话留着，重新加回来才能接上历史记录。
// 但下面的 restoreContactsForPrivateSessions 是条数据抢救逻辑：它看到
// 「有会话却没联系人」就认定联系人表丢了，照着会话把联系人重建回来，
// 于是刚删掉的好友立刻复活。这里把用户的主动删除记一笔，让抢救逻辑跳过
// 它们；重新加好友时 addChatContact 会自动销掉墓碑。
const REMOVED_CONTACTS_KEY = "ai_phone_removed_contacts_v1";
registerKvMigration(REMOVED_CONTACTS_KEY);

function loadRemovedContactIds(): Set<string> {
    if (typeof window === "undefined") return new Set<string>();
    try {
        const raw = kvGet(REMOVED_CONTACTS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        const ids: string[] = Array.isArray(parsed) ? parsed.filter((id: unknown): id is string => typeof id === "string" && !!id) : [];
        return new Set<string>(ids);
    } catch {
        return new Set<string>();
    }
}

function saveRemovedContactIds(ids: Set<string>): void {
    if (typeof window === "undefined") return;
    kvSet(REMOVED_CONTACTS_KEY, JSON.stringify([...ids]));
}

function markContactRemoved(characterId: string): void {
    if (!characterId) return;
    const ids = loadRemovedContactIds();
    if (ids.has(characterId)) return;
    ids.add(characterId);
    saveRemovedContactIds(ids);
}

function unmarkContactRemoved(characterId: string): void {
    if (!characterId) return;
    const ids = loadRemovedContactIds();
    if (!ids.delete(characterId)) return;
    saveRemovedContactIds(ids);
}

function restoreContactsForPrivateSessions(contacts: ChatContact[], sessions: ChatSession[]): NormalizedList<ChatContact> {
    const characterIds = new Set(loadCharacters().map(character => character.id));
    const removedByUser = loadRemovedContactIds();
    const privateSessionsWithMessages = sessions.filter(session =>
        !session.isGroup
        && session.contactId
        && characterIds.has(session.contactId)
        && !removedByUser.has(session.contactId)
        && Boolean(getLastVisibleSessionMessage(session.id))
    );
    if (privateSessionsWithMessages.length === 0 || contacts.length >= privateSessionsWithMessages.length) {
        return { items: contacts, changed: false };
    }
    if (contacts.length > 0 && contacts.length > Math.floor(privateSessionsWithMessages.length / 2)) {
        return { items: contacts, changed: false };
    }

    const contactIds = new Set(contacts.map(contact => contact.characterId));
    const restored: ChatContact[] = [...contacts];
    let changed = false;

    for (const session of privateSessionsWithMessages) {
        if (contactIds.has(session.contactId)) continue;
        const safeId = session.contactId.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 80) || Date.now().toString(36);
        restored.push({
            id: `contact_recovered_${safeId}`,
            characterId: session.contactId,
            addedAt: session.updatedAt || new Date().toISOString(),
        });
        contactIds.add(session.contactId);
        changed = true;
    }

    const normalized = normalizeChatContacts(restored);
    return { items: normalized.items, changed: changed || normalized.changed };
}

function redirectMessagesToPreferredSessions(redirects: Map<string, string>): number {
    if (redirects.size === 0) return 0;
    const affectedSessionIds = new Set<string>();
    const changedMessages: ChatMessage[] = [];

    _messagesCache = _messagesCache.map(message => {
        const nextSessionId = redirects.get(message.sessionId);
        if (!nextSessionId || nextSessionId === message.sessionId) return message;
        affectedSessionIds.add(nextSessionId);
        const updated = { ...message, sessionId: nextSessionId };
        changedMessages.push(updated);
        return updated;
    });

    if (changedMessages.length === 0) return 0;
    dbPutMessages(changedMessages);
    affectedSessionIds.forEach(reindexSessionMessageOrders);
    return changedMessages.length;
}

function normalizeLegacyTextToolHistory(messages: ChatMessage[]): {
    items: ChatMessage[];
    changedMessages: ChatMessage[];
} {
    const byId = new Map(messages.map(message => [message.id, message]));
    const changed = new Map<string, ChatMessage>();
    const added: ChatMessage[] = [];
    const sorted = [...messages].sort(compareChatMessages);

    for (const original of sorted) {
        const current = byId.get(original.id) || original;

        if (current.role === "user" && current.mediaType === "tool_result" && !current.nativeToolResult) {
            const normalized = { ...current, role: "tool" as const };
            byId.set(current.id, normalized);
            changed.set(current.id, normalized);
            continue;
        }

        if (current.role !== "assistant" || current.mediaType !== "tool_result" || current.nativeToolResult) continue;
        const directiveText = extractTextToolDirectiveText(current.content);
        if (!directiveText) continue;

        const currentTime = parseIsoTime(current.createdAt);
        const candidateCopies = sorted
            .map(message => byId.get(message.id) || message)
            .filter(message => {
                if (
                    message.sessionId !== current.sessionId
                    || message.role !== "assistant"
                    || message.mediaType !== "tool_notice"
                    || !message.rawResponseText
                ) return false;
                if (message.rawResponseText === current.content) return true;
                const copyTime = parseIsoTime(message.createdAt);
                return Math.abs(copyTime - currentTime) < 60_000
                    && extractTextToolDirectiveText(message.rawResponseText) === directiveText;
            });
        const copyGroups = new Map<string, ChatMessage[]>();
        for (const copy of candidateCopies) {
            if (!copy.responseBatchId) continue;
            const group = copyGroups.get(copy.responseBatchId) || [];
            group.push(copy);
            copyGroups.set(copy.responseBatchId, group);
        }
        const currentOrder = getStableMessageOrder(current);
        const matchingCopies = [...copyGroups.values()].sort((left, right) => {
            const score = (group: ChatMessage[]) => Math.min(...group.map(copy => {
                const copyOrder = getStableMessageOrder(copy);
                if (currentOrder !== null && copyOrder !== null) {
                    return copyOrder >= currentOrder
                        ? copyOrder - currentOrder
                        : 1_000_000 + currentOrder - copyOrder;
                }
                return Math.abs(parseIsoTime(copy.createdAt) - currentTime);
            }));
            return score(left) - score(right);
        })[0] || [];

        const responseBatchId = matchingCopies[0]?.responseBatchId || current.responseBatchId || createResponseBatchId();
        const copyOrders = matchingCopies
            .map(message => getStableMessageOrder(message))
            .filter((order): order is number => order !== null);
        const nextOrder = copyOrders.length > 0
            ? Math.max(...copyOrders) + 0.0001
            : current.order;
        const normalizedCall: ChatMessage = {
            ...current,
            content: directiveText,
            mediaType: "tool_call",
            responseBatchId,
            rawResponseText: undefined,
            order: nextOrder,
        };
        byId.set(current.id, normalizedCall);
        changed.set(current.id, normalizedCall);

        for (const copy of matchingCopies) {
            const normalizedCopy: ChatMessage = {
                ...copy,
                mediaType: undefined,
                responseBatchId,
            };
            byId.set(copy.id, normalizedCopy);
            changed.set(copy.id, normalizedCopy);
        }
    }

    for (const original of sorted) {
        const current = byId.get(original.id) || original;
        if (
            current.role !== "assistant"
            || current.mediaType !== "tool_notice"
            || !current.rawResponseText
            || !current.responseBatchId
        ) continue;
        const directiveText = extractTextToolDirectiveText(current.rawResponseText);
        if (!directiveText) continue;

        const batchCopies = sorted
            .map(message => byId.get(message.id) || message)
            .filter(message =>
                message.sessionId === current.sessionId
                && message.responseBatchId === current.responseBatchId
                && message.role === "assistant"
                && message.mediaType === "tool_notice"
            );
        for (const copy of batchCopies) {
            const normalizedCopy: ChatMessage = { ...copy, mediaType: undefined };
            byId.set(copy.id, normalizedCopy);
            changed.set(copy.id, normalizedCopy);
        }

        const copyOrders = batchCopies
            .map(message => getStableMessageOrder(message))
            .filter((order): order is number => order !== null);
        const toolCall: ChatMessage = {
            id: createMessageId(),
            sessionId: current.sessionId,
            role: "assistant",
            content: directiveText,
            status: current.status,
            createdAt: current.createdAt,
            order: copyOrders.length > 0 ? Math.max(...copyOrders) + 0.0001 : current.order,
            responseBatchId: current.responseBatchId,
            responseRoundId: current.responseRoundId,
            editableResponseText: current.editableResponseText,
            mediaType: "tool_call",
            senderCharacterId: current.senderCharacterId,
            senderName: current.senderName,
        };
        added.push(toolCall);
        byId.set(toolCall.id, toolCall);
        changed.set(toolCall.id, toolCall);
    }

    return {
        items: [...messages.map(message => byId.get(message.id) || message), ...added],
        changedMessages: [...changed.values()],
    };
}

function refreshSessionPreviewMetadata(sessions: ChatSession[]): NormalizedList<ChatSession> {
    let changed = false;
    const items = sessions.map(session => {
        const lastMsg = getLastVisibleSessionMessage(session.id);
        const nextLastMessageId = lastMsg?.id;
        const nextPreview = lastMsg ? getChatMessagePreview(lastMsg) : "";
        const nextUpdatedAt = lastMsg?.createdAt || session.updatedAt;
        if (
            session.lastMessageId === nextLastMessageId
            && (session.lastMessagePreview || "") === nextPreview
            && session.updatedAt === nextUpdatedAt
        ) {
            return session;
        }
        changed = true;
        return {
            ...session,
            lastMessageId: nextLastMessageId,
            lastMessagePreview: nextPreview,
            updatedAt: nextUpdatedAt,
        };
    });
    return { items, changed };
}

/**
 * Hydrate in-memory caches from IndexedDB. Must be awaited once at app startup
 * before any chat data is accessed. Concurrent calls share the same promise;
 * a failed attempt allows the next call to retry.
 */
export function hydrateChatStorage(): Promise<void> {
    if (_hydrated || typeof window === "undefined") return Promise.resolve();
    if (_hydratePromise) return _hydratePromise;
    _hydratePromise = initChatDb().then(data => {
        const normalizedToolHistory = normalizeLegacyTextToolHistory(data.messages);
        _messagesCache = normalizedToolHistory.items;
        if (normalizedToolHistory.changedMessages.length > 0) {
            dbPutMessages(normalizedToolHistory.changedMessages);
        }
        let normalizedContacts = normalizeChatContacts(data.contacts);
        const normalizedSessions = normalizeChatSessions(data.sessions);
        const redirectedMessages = redirectMessagesToPreferredSessions(normalizedSessions.redirects);
        const refreshedSessions = refreshSessionPreviewMetadata(normalizedSessions.items);
        normalizedContacts = restoreContactsForPrivateSessions(normalizedContacts.items, normalizedSessions.items);
        _contactsCache = normalizedContacts.items;
        _sessionsCache = refreshedSessions.items;
        if (normalizedContacts.changed) dbReplaceContacts(normalizedContacts.items);
        if (normalizedSessions.changed || redirectedMessages > 0 || refreshedSessions.changed) dbReplaceSessions(refreshedSessions.items);
        _hydrated = true;
    }).catch(err => {
        console.warn("[ChatStorage] hydration failed, will retry on next call:", err);
        _hydratePromise = null;
    });
    return _hydratePromise;
}

export function isChatStorageHydrated(): boolean {
    return _hydrated;
}

function _loadAllMessages(): ChatMessage[] {
    return _messagesCache;
}

// ── CRUD for Contacts ─────────────────────────
export function loadChatContacts(): ChatContact[] {
    let normalized = normalizeChatContacts(_contactsCache);
    normalized = restoreContactsForPrivateSessions(normalized.items, _sessionsCache);
    if (normalized.changed) {
        _contactsCache = normalized.items;
        if (_hydrated && typeof window !== "undefined") dbReplaceContacts(normalized.items);
    }
    return _contactsCache;
}

export function saveChatContacts(contacts: ChatContact[]) {
    const normalized = normalizeChatContacts(contacts);
    _contactsCache = normalized.items;
    if (!_hydrated && typeof window !== "undefined") {
        console.warn("[ChatStorage] saveChatContacts before hydration; using additive write to avoid replacing existing contacts.");
        dbPutContacts(normalized.items);
        return;
    }
    dbReplaceContacts(normalized.items);
}

export function addChatContact(characterId: string): ChatContact | null {
    // 任何一条"重新加上好友"的路径都会走到这里（通过好友申请、搜索添加、
    // 后台引擎重新建联系），统一在这里解除删除状态，不会漏。
    unmarkContactRemoved(characterId);
    const contacts = loadChatContacts();
    if (contacts.find(c => c.characterId === characterId)) return null; // already exists

    const newContact: ChatContact = {
        id: `contact_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        characterId,
        addedAt: new Date().toISOString()
    };
    saveChatContacts([...contacts, newContact]);
    return newContact;
}

export function removeChatContact(characterId: string) {
    const contacts = loadChatContacts();
    saveChatContacts(contacts.filter(c => c.characterId !== characterId));
    markContactRemoved(characterId);
}

// ── CRUD for Sessions ─────────────────────────
export function loadChatSessions(): ChatSession[] {
    const normalized = normalizeChatSessions(_sessionsCache);
    const redirectedMessages = redirectMessagesToPreferredSessions(normalized.redirects);
    const refreshed = refreshSessionPreviewMetadata(normalized.items);
    if (normalized.changed || redirectedMessages > 0 || refreshed.changed) {
        _sessionsCache = refreshed.items;
        if (_hydrated && typeof window !== "undefined") dbReplaceSessions(refreshed.items);
    }
    return _sessionsCache;
}

export function saveChatSessions(sessions: ChatSession[]) {
    const normalized = normalizeChatSessions(sessions);
    const redirectedMessages = redirectMessagesToPreferredSessions(normalized.redirects);
    const refreshed = refreshSessionPreviewMetadata(normalized.items);
    _sessionsCache = refreshed.items;
    if (!_hydrated && typeof window !== "undefined") {
        console.warn("[ChatStorage] saveChatSessions before hydration; using additive write to avoid replacing existing sessions.");
        dbPutSessions(refreshed.items);
        return;
    }
    if (normalized.changed || redirectedMessages > 0 || refreshed.changed) dbReplaceSessions(refreshed.items);
    else dbPutSessions(refreshed.items);
}

export function createOrGetSession(contactId: string): ChatSession {
    const sessions = loadChatSessions();
    const existing = sessions.find(s => s.contactId === contactId);
    if (existing) return existing;

    const newSession: ChatSession = {
        id: `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        contactId,
        unreadCount: 0,
        updatedAt: new Date().toISOString(),
        isPinned: false,
        bilingualTranslationEnabled: true,
        collapseBilingualTranslation: true,
        visionImagePromptLimit: DEFAULT_VISION_IMAGE_PROMPT_LIMIT,
    };
    saveChatSessions([newSession, ...sessions]); // Prepend new session
    return newSession;
}

export function createGroupSession(groupName: string, participantIds: string[], options?: { isSpectator?: boolean; userIdentityIds?: string[] }): ChatSession {
    const sessions = loadChatSessions();
    const isSpectator = options?.isSpectator === true;
    const userIdentityIds = isSpectator ? [] : (options?.userIdentityIds || []);
    const newSession: ChatSession = {
        id: `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        contactId: `group_${Date.now()}`, // synthetic contactId for group
        unreadCount: 0,
        updatedAt: new Date().toISOString(),
        isPinned: false,
        bilingualTranslationEnabled: true,
        collapseBilingualTranslation: true,
        visionImagePromptLimit: DEFAULT_VISION_IMAGE_PROMPT_LIMIT,
        isGroup: true,
        groupName,
        participantIds,
        // 围观群用户不在群内，群主落在第一位成员头上
        groupOwnerId: isSpectator ? participantIds[0] : "self",
        ...(isSpectator ? { isSpectator: true } : {}),
        ...(userIdentityIds.length > 0 ? { userIdentityIds, activeUserIdentityId: userIdentityIds[0] } : {}),
    };
    saveChatSessions([newSession, ...sessions]);
    return newSession;
}

/** 聊天番外的消息挂在「fanwai:正篇会话id」下：不在会话列表里，正篇删掉时一起删 */
export const CHAT_FANWAI_SESSION_PREFIX = "fanwai:";

export function deleteChatSession(sessionId: string) {
    const sessions = loadChatSessions();
    const filtered = sessions.filter(s => s.id !== sessionId);
    saveChatSessions(filtered);
    dbDeleteSession(sessionId);
    clearChatSessionMessages(sessionId); // Cleanup associated messages
    if (_messagesCache.some(m => m.sessionId === CHAT_FANWAI_SESSION_PREFIX + sessionId)) {
        clearChatSessionMessages(CHAT_FANWAI_SESSION_PREFIX + sessionId);
    }
}

// 把一个会话的全部消息挪到另一个会话名下（重复会话合并用）。
// 两边的 order 序号各自从 0 起，直接混排会串位，挪完后按时间重排目标会话。
export function reassignChatSessionMessages(fromSessionId: string, toSessionId: string): number {
    if (fromSessionId === toSessionId) return 0;
    const changed: ChatMessage[] = [];
    const fromFanwai = CHAT_FANWAI_SESSION_PREFIX + fromSessionId;
    const toFanwai = CHAT_FANWAI_SESSION_PREFIX + toSessionId;
    _messagesCache = _messagesCache.map(message => {
        // 番外跟着正篇一起挪
        if (message.sessionId === fromFanwai) {
            const updated = { ...message, sessionId: toFanwai };
            changed.push(updated);
            return updated;
        }
        if (message.sessionId !== fromSessionId) return message;
        const updated = { ...message, sessionId: toSessionId };
        changed.push(updated);
        return updated;
    });
    if (changed.length === 0) return 0;
    dbPutMessages(changed);
    reindexSessionMessageOrdersByTime(toSessionId);
    return changed.length;
}

// ── CRUD for Messages ─────────────────────────
export function loadChatMessages(sessionId: string, limit?: number): ChatMessage[] {
    const all = getSortedSessionMessages(sessionId);
    if (limit && limit < all.length) return all.slice(-limit);
    return all;
}

function createMessageId(): string {
    return `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createResponseBatchId(): string {
    return `resp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createResponseRoundId(): string {
    return `round_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createToolExecutionId(): string {
    return `toolrun_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/** 角色改了用户日历后插的那条灰色通知。它和回复同一批、多半存成 assistant，但不是角色说的话：
 *  原样进提示词，模型就会把「X修改了你的日历：…」学成自己的台词，写成普通气泡（有时还不带动作块，改不成） */
export function isCalendarChangeNotice(msg: object): boolean {
    const value = msg as { calendarChangeNotice?: unknown; origin?: unknown };
    return value.calendarChangeNotice === true || value.origin === "calendar_character_action";
}

/** 双 user 群里 {{user}} 发的每一条记上是哪个身份说的（现在的发言身份）；番外跟着正篇的群 */
function stampGroupUserIdentity(msg: ChatMessage): void {
    if (msg.role !== "user" || msg.senderIdentityId) return;
    const baseId = msg.sessionId.startsWith(CHAT_FANWAI_SESSION_PREFIX) ? msg.sessionId.slice(CHAT_FANWAI_SESSION_PREFIX.length) : msg.sessionId;
    const sess = _sessionsCache.find(s => s.id === baseId);
    const ids = sess?.isGroup && !sess.isSpectator ? sess.userIdentityIds || [] : [];
    if (ids.length < 2) return;
    msg.senderIdentityId = sess?.activeUserIdentityId && ids.includes(sess.activeUserIdentityId) ? sess.activeUserIdentityId : ids[0];
}

export function pushChatMessage(msg: Omit<ChatMessage, "id" | "createdAt" | "status"> & {
    status?: ChatMessageStatus;
    createdAt?: string;
}): ChatMessage {
    let newMsg: ChatMessage = {
        ...msg,
        id: createMessageId(),
        createdAt: msg.createdAt || new Date().toISOString(),
        order: getNextMessageOrder(msg.sessionId),
        status: msg.status || "sent"
    };
    stampGroupUserIdentity(newMsg);
    newMsg = withMaterializedAvatarRefs(newMsg);

    // 聊天插件织入点：消息落库前同步改写（全部消息路径都会经过这里）
    const pluginResult = runChatPluginTransformSync("message.beforePersist", { message: newMsg });
    if (pluginResult.message && typeof pluginResult.message === "object" && pluginResult.message.id === newMsg.id) {
        newMsg = pluginResult.message;
    }

    _messagesCache.push(newMsg);
    dbPutMessage(newMsg);

    // Auto update session last message only for records that can produce a list preview.
    // 优化：直接增量更新内存会话缓存并异步写单条，避免每次发送都走 loadChatSessions +
    // saveChatSessions 触发全量会话预览重算（会话/消息多了以后会明显卡顿）。
    const preview = getChatMessagePreview(newMsg);
    const sessIdx = _sessionsCache.findIndex(s => s.id === msg.sessionId);
    if (sessIdx !== -1 && isSessionPreviewCandidate(newMsg)) {
        const target = _sessionsCache[sessIdx];
        target.lastMessageId = newMsg.id;
        if (preview) target.lastMessagePreview = preview;
        target.updatedAt = newMsg.createdAt;
        dbPutSessions([target]);
    } else if (sessIdx === -1) {
        // 缓存未命中（极端情况）：回退全量路径，保证列表预览仍会刷新
        const sessions = loadChatSessions();
        const idx2 = sessions.findIndex(s => s.id === msg.sessionId);
        if (idx2 !== -1 && isSessionPreviewCandidate(newMsg)) {
            sessions[idx2].lastMessageId = newMsg.id;
            if (preview) sessions[idx2].lastMessagePreview = preview;
            sessions[idx2].updatedAt = newMsg.createdAt;
            saveChatSessions(sessions);
        }
    }

    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(CHAT_MESSAGE_PUSHED_EVENT, { detail: { message: newMsg } }));
    }
    emitChatPluginEvent("message.persisted", { message: newMsg });

    return newMsg;
}

export function upsertImportedChatMessage(msg: ChatMessage): { message: ChatMessage; inserted: boolean } {
    const existing = _messagesCache.find(item => item.id === msg.id);
    if (existing) return { message: existing, inserted: false };

    const newMsg: ChatMessage = {
        ...msg,
        status: msg.status || "sent",
        createdAt: msg.createdAt || new Date().toISOString(),
        order: typeof msg.order === "number" ? msg.order : getNextMessageOrder(msg.sessionId),
    };

    _messagesCache.push(newMsg);
    dbPutMessage(newMsg);

    const preview = getChatMessagePreview(newMsg);
    const sessions = loadChatSessions();
    const sessIdx = sessions.findIndex(s => s.id === newMsg.sessionId);
    if (sessIdx !== -1 && isSessionPreviewCandidate(newMsg)) {
        const currentLast = getLastVisibleSessionMessage(newMsg.sessionId);
        if (!currentLast || currentLast.id === newMsg.id) {
            sessions[sessIdx].lastMessageId = newMsg.id;
            if (preview) sessions[sessIdx].lastMessagePreview = preview;
            sessions[sessIdx].updatedAt = newMsg.createdAt;
            saveChatSessions(sessions);
        }
    }

    return { message: newMsg, inserted: true };
}

function removeFirstExactResponsePart(rawResponseText: string, content: string): string {
    const part = content.trim();
    if (!part) return rawResponseText;
    const index = rawResponseText.indexOf(part);
    if (index === -1) return rawResponseText;
    return `${rawResponseText.slice(0, index)}${rawResponseText.slice(index + part.length)}`
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function formatStateValuesForRaw(stateValues?: StateValue[]): string {
    if (!stateValues || stateValues.length === 0) return "";
    return stateValues.map(item => `[${item.name}:${item.value}]`).join("");
}

function messageToEditableRawPart(message: ChatMessage): string {
    if (message.mediaType === "tool_notice" || message.mediaType === "tool_result") return "";
    // 角色改日历的那条灰色通知不是回复正文：拼进原文的话，一编辑保存就变成角色发的普通气泡
    if (isCalendarChangeNotice(message)) return "";
    if (message.mediaType === "poke") {
        const sender = message.mediaData?.pokeSender?.trim();
        const target = message.mediaData?.pokeTarget?.trim();
        if (sender && target) return `[${sender}拍了拍${target}]`;
    }
    if (message.mediaType === "avatar_change") return "[换头像]";
    if (message.mediaType === "reaction") {
        const emoji = message.mediaData?.reactionEmoji?.trim();
        return emoji ? `[回应:${emoji}:${message.mediaData?.reactionPreview?.trim() || ""}]` : "";
    }
    if (message.mediaType === "image") {
        const label = message.mediaData?.label?.trim() || message.content.trim();
        if (label) return `[照片:${label}]`;
    }
    // 语音条、表情包、位置、音乐、红包这些，文字在 mediaData 里、content 是空的：
    // 按给模型看的那套写法还原成 AI 原文，不然删掉同一次回复里的别条，重建原文时它们就丢了，
    // 再「编辑回复」一保存，这条也跟着没了
    if (message.mediaType) {
        const formatted = formatRichMediaForHistory(message, "", "").trim();
        if (formatted) return formatted;
    }
    return message.content.trim();
}

function rebuildEditableRawFromRemainingBatch(messages: ChatMessage[]): string {
    const sorted = [...messages]
        .filter(message => message.role === "assistant")
        .sort(compareChatMessages);
    if (sorted.length === 0) return "";

    const metaCarrier = sorted.find(message =>
        (message.stateValues && message.stateValues.length > 0)
        || message.statusPanel
        || message.innerMonologue
    );
    const headerParts = [
        formatStateValuesForRaw(metaCarrier?.stateValues),
        metaCarrier?.statusPanel ? `[状态栏]${metaCarrier.statusPanel}[/状态栏]` : "",
        metaCarrier?.innerMonologue ? `[内心]${metaCarrier.innerMonologue}[/内心]` : "",
    ].filter(Boolean);
    const batchId = sorted[0].responseBatchId;
    const bodyParts = sorted
        // 这次回复里撤回的自己那条：[撤回:…] 跟在它后面
        .flatMap(message => [
            messageToEditableRawPart(message),
            batchId && message.retractBatchId === batchId ? formatRetractTag(message.retractQuote || "") : "",
        ])
        .filter(part => part.length > 0);
    // 撤回的是更早那几次回复里的消息：放在最后
    const earlierRetracts = batchId
        ? _messagesCache
            .filter(message => message.retractBatchId === batchId && message.responseBatchId !== batchId)
            // 当时只写了 [撤回] 的，挪到最后就得写上原文才认得出是哪条
            .map(message => formatRetractTag(message.retractQuote
                || reactionMatchText(message).replace(/[\[\]]/g, "").slice(0, 30)))
        : [];

    return [...headerParts, ...bodyParts, ...earlierRetracts].join("\n\n").trim();
}

/** 「编辑回复」打开时用：以前删过同一次回复里的别条，原文里可能已经丢了语音条、表情包这类。
 *  缺了就按还在的这几条重建；没缺就原样给，不动原文里的其它写法 */
export function editableRawForResponseBatch(sessionId: string, responseBatchId: string, rawResponseText: string): string {
    const batch = _messagesCache.filter(message =>
        message.sessionId === sessionId
        && message.responseBatchId === responseBatchId
        && message.role === "assistant"
    );
    const missingMedia = batch.some(message => {
        if (!message.mediaType || message.mediaType === "image" || message.mediaType === "poke" || message.mediaType === "reaction" || message.mediaType === "avatar_change") return false;
        // 日历通知本来就不在 AI 原文里，不算「丢了」
        if (isCalendarChangeNotice(message)) return false;
        if (message.mediaType === "tool_notice" || message.mediaType === "tool_result" || message.mediaType === "tool_call") return false;
        const formatted = formatRichMediaForHistory(message, "", "").trim();
        const label = String(message.mediaData?.label ?? "").trim();
        if (!formatted && !label) return false;
        return !(formatted && rawResponseText.includes(formatted)) && !(label && rawResponseText.includes(label));
    });
    if (!missingMedia) return rawResponseText;
    return rebuildEditableRawFromRemainingBatch(batch) || rawResponseText;
}

function normalizeParsedRawPartForCompare(part: ReturnType<typeof parseAIResponse>["parts"][number]): string {
    if (part.mediaType === "reaction" || part.mediaType === "avatar_change") return "";
    if (part.mediaType === "poke") {
        const sender = part.mediaData?.pokeSender?.trim();
        const target = part.mediaData?.pokeTarget?.trim();
        return sender && target ? `${sender} 拍了拍 ${target}` : "";
    }
    if (part.mediaType === "image") {
        return part.mediaData?.label?.trim() || part.content.trim();
    }
    return part.content.trim();
}

function rawTextStillContainsDeletedPart(rawText: string, deleted: ChatMessage): boolean {
    const deletedText = deleted.content.trim();
    if (deletedText && rawText.includes(deletedText)) return true;
    try {
        return parseAIResponse(rawText, []).parts.some(part => {
            if (deleted.mediaType === "poke" && part.mediaType === "poke") return true;
            if (deleted.mediaType === "reaction" && part.mediaType === "reaction") return true;
            if (deleted.mediaType === "avatar_change" && part.mediaType === "avatar_change") return true;
            const normalized = normalizeParsedRawPartForCompare(part);
            if (!normalized) return false;
            return normalized === deletedText
                || (!!deletedText && normalized.includes(deletedText))
                || (!!deleted.mediaData?.label && normalized.includes(String(deleted.mediaData.label)));
        });
    } catch {
        return false;
    }
}

function syncDeletedResponseBatchMetadata(deletedMessages: ChatMessage[]): void {
    const deletedByBatch = new Map<string, ChatMessage[]>();
    const deletedByRound = new Map<string, ChatMessage[]>();
    for (const message of deletedMessages) {
        if (message.responseBatchId) {
            const key = `${message.sessionId}\u0000${message.responseBatchId}`;
            const batch = deletedByBatch.get(key) || [];
            batch.push(message);
            deletedByBatch.set(key, batch);
        }
        if (message.responseRoundId) {
            const key = `${message.sessionId}\u0000${message.responseRoundId}`;
            const round = deletedByRound.get(key) || [];
            round.push(message);
            deletedByRound.set(key, round);
        }
    }

    const changed = new Map<string, ChatMessage>();
    for (const [key, deletedBatch] of deletedByBatch) {
        const separatorIndex = key.indexOf("\u0000");
        const sessionId = key.slice(0, separatorIndex);
        const responseBatchId = key.slice(separatorIndex + 1);
        const remainingBatch = _messagesCache.filter(message =>
            message.sessionId === sessionId && message.responseBatchId === responseBatchId
        );
        const rawCarrier = remainingBatch.find(message => message.rawResponseText !== undefined)
            || deletedBatch.find(message => message.rawResponseText !== undefined);
        if (rawCarrier?.rawResponseText === undefined) continue;

        const assistantDeleted = [...deletedBatch].sort(compareChatMessages).filter(deleted =>
            deleted.role === "assistant"
            && deleted.mediaType !== "tool_notice"
            && deleted.mediaType !== "tool_result"
        );
        let nextRaw = rawCarrier.rawResponseText;
        let needsRebuild = remainingBatch.some(message => message.role === "assistant") && assistantDeleted.length > 0;
        for (const deleted of assistantDeleted) {
            const before = nextRaw;
            nextRaw = removeFirstExactResponsePart(nextRaw, deleted.content);
            if (nextRaw === before && rawTextStillContainsDeletedPart(nextRaw, deleted)) {
                needsRebuild = true;
            }
        }
        if (needsRebuild) {
            const rebuilt = rebuildEditableRawFromRemainingBatch(remainingBatch);
            if (rebuilt) nextRaw = rebuilt;
        }
        if (nextRaw === rawCarrier.rawResponseText) continue;

        for (const message of remainingBatch) {
            if (message.rawResponseText === undefined || message.rawResponseText === nextRaw) continue;
            changed.set(message.id, { ...message, rawResponseText: nextRaw });
        }
    }

    for (const [key, deletedRound] of deletedByRound) {
        const separatorIndex = key.indexOf("\u0000");
        const sessionId = key.slice(0, separatorIndex);
        const responseRoundId = key.slice(separatorIndex + 1);
        const remainingRound = _messagesCache.filter(message =>
            message.sessionId === sessionId && message.responseRoundId === responseRoundId
        );
        const editableCarrier = remainingRound.find(message => message.editableResponseText !== undefined)
            || deletedRound.find(message => message.editableResponseText !== undefined);
        if (editableCarrier?.editableResponseText === undefined) continue;

        let nextEditable = editableCarrier.editableResponseText;
        for (const deleted of [...deletedRound].sort(compareChatMessages)) {
            if (
                deleted.role !== "assistant"
                || deleted.mediaType === "tool_notice"
                || deleted.mediaType === "tool_result"
            ) continue;
            nextEditable = removeFirstExactResponsePart(nextEditable, deleted.content);
        }
        if (nextEditable === editableCarrier.editableResponseText) continue;

        for (const message of remainingRound) {
            if (message.editableResponseText === undefined || message.editableResponseText === nextEditable) continue;
            const current = changed.get(message.id) || message;
            changed.set(message.id, { ...current, editableResponseText: nextEditable });
        }
    }

    if (changed.size === 0) return;
    _messagesCache = _messagesCache.map(message => changed.get(message.id) || message);
    dbPutMessages([...changed.values()]);
}

// 通话留痕（「[我发起了语音通话]」这类）渲染成灰色系统小字
export const CALL_SYSTEM_TEXT_RE = /\[我(?:向.+)?(?:发起了|挂断了|拒绝了|取消了)(?:群?(?:语音|视频)通话)/;

/** 拍一拍/群管理通知/通话留痕渲染成灰色系统小字，没有 💭 面板入口——
 *  状态栏/内心独白/状态值挂上去会被显示层吞掉，挂载时必须跳过它们 */
export function canCarryFoldedPanel(part: { content?: string; mediaType?: ChatMessage["mediaType"] }): boolean {
    if (part.mediaType === "poke" || part.mediaType === "group_admin_notice" || part.mediaType === "reaction" || part.mediaType === "avatar_change") return false;
    return !CALL_SYSTEM_TEXT_RE.test(part.content || "");
}

/** 状态栏、内心独白、状态值、思维链只挂在一次回复的第一条气泡上。删掉驮着它们的那条时，
 *  顺延到这次回复剩下的第一条能显示面板的消息上，不跟着一起没了；整次回复都删光就不管。
 *  要在 syncDeletedResponseBatchMetadata 之前跑：那边重建原文时按剩下的消息找状态栏。 */
function carryFoldedPanelToRemainingBatch(deletedMessages: ChatMessage[]): void {
    const changed = new Map<string, ChatMessage>();
    for (const deleted of [...deletedMessages].sort(compareChatMessages)) {
        if (deleted.role !== "assistant" || !deleted.responseBatchId) continue;
        const hasState = !!(deleted.stateValues && deleted.stateValues.length > 0);
        if (!deleted.statusPanel && !deleted.innerMonologue && !deleted.reasoningText && !hasState) continue;
        const target = _messagesCache
            .filter(message =>
                message.sessionId === deleted.sessionId
                && message.responseBatchId === deleted.responseBatchId
                && message.role === "assistant"
                && message.mediaType !== "tool_notice"
                && message.mediaType !== "tool_result"
                && canCarryFoldedPanel(message)
            )
            .sort(compareChatMessages)[0];
        if (!target) continue;
        const next = { ...(changed.get(target.id) || target) };
        if (!next.statusPanel && deleted.statusPanel) {
            next.statusPanel = deleted.statusPanel;
            next.statusRegionMode = deleted.statusRegionMode;
        }
        if (!next.innerMonologue && deleted.innerMonologue) next.innerMonologue = deleted.innerMonologue;
        if (!next.reasoningText && deleted.reasoningText) next.reasoningText = deleted.reasoningText;
        if (hasState && !(next.stateValues && next.stateValues.length > 0)) {
            next.stateValues = deleted.stateValues;
            next.freshStateValues = deleted.freshStateValues;
        }
        changed.set(target.id, next);
    }
    if (changed.size === 0) return;
    _messagesCache = _messagesCache.map(message => changed.get(message.id) || message);
    dbPutMessages([...changed.values()]);
}

function expandToolExecutionDeleteSet(messages: ChatMessage[]): ChatMessage[] {
    const toolExecutionIds = new Set(
        messages
            .map(message => message.toolExecutionId)
            .filter((id): id is string => !!id),
    );
    if (toolExecutionIds.size === 0) return messages;

    const messageIds = new Set(messages.map(message => message.id));
    const sessionIds = new Set(messages.map(message => message.sessionId));
    const expanded = [...messages];
    for (const message of _messagesCache) {
        if (
            messageIds.has(message.id)
            || !sessionIds.has(message.sessionId)
            || !message.toolExecutionId
            || !toolExecutionIds.has(message.toolExecutionId)
        ) continue;
        messageIds.add(message.id);
        expanded.push(message);
    }
    return expanded;
}

/** {{user}} 贴表情的那条灰字被删了：跟角色那边一样，被贴那条下面的小方框也跟着没（清掉它的 userReaction）。
 *  已经换成别的表情了（换表情时先删旧灰字）就不动；要在 _messagesCache 去掉删除项之后跑 */
function dropUserReactionsOfDeletedNotices(deletedMessages: readonly ChatMessage[]): void {
    const changed: ChatMessage[] = [];
    for (const notice of deletedMessages) {
        if (!isUserReactionNotice(notice)) continue;
        const targetId = notice.mediaData?.reactionTargetId;
        const emoji = notice.mediaData?.reactionEmoji;
        if (!targetId || !emoji) continue;
        const idx = _messagesCache.findIndex(m => m.id === targetId);
        if (idx < 0) continue;
        const target = _messagesCache[idx];
        if (!target.userReaction || stripEmojiVariation(target.userReaction) !== stripEmojiVariation(emoji)) continue;
        if (_messagesCache.some(m => isUserReactionNotice(m) && m.mediaData?.reactionTargetId === targetId)) continue;
        const next = { ...target };
        delete next.userReaction;
        _messagesCache[idx] = next;
        changed.push(next);
    }
    if (changed.length > 0) dbPutMessages(changed);
}

// ── 角色自己换头像 ──
// 角色在回复里写 [换头像]：把 {{user}} 最近发的那张照片记成这个聊天里 TA 的头像（和点头像换的是同一处 avatarOverrides）。
// 先记成「chatmsg:照片消息id」，聊天窗显示时裁成方形存进图片库，再换成图片库 id（见 use-chat-avatar-overrides）。
// 那条灰字提示记着换之前是哪张：删掉提示（包括重说这一轮）时，头像还是这张就换回去。

export const CHAT_AVATAR_OVERRIDES_CHANGED_EVENT = "chat-avatar-overrides-changed";
export const CHAT_MESSAGE_AVATAR_PREFIX = "chatmsg:";
/** 往回找 {{user}} 发的照片最多看这么多条，太久以前的不算 */
const AVATAR_PHOTO_LOOKBACK = 40;
/** 「chatmsg:照片id」→ 裁好存进图片库的 id。单聊的提示要等前面的气泡一条条显示完才落库，
 *  常常比照片裁好还晚：落库时按这张表换掉，删提示时才对得上现在的头像 */
const materializedAvatarRefs = new Map<string, string>();

function withMaterializedAvatarRefs(message: ChatMessage): ChatMessage {
    if (message.mediaType !== "avatar_change" || !message.mediaData) return message;
    const ref = materializedAvatarRefs.get(message.mediaData.avatarRef || "");
    const prev = materializedAvatarRefs.get(message.mediaData.avatarPrevRef || "");
    if (!ref && !prev) return message;
    return {
        ...message,
        mediaData: { ...message.mediaData, ...(ref ? { avatarRef: ref } : {}), ...(prev ? { avatarPrevRef: prev } : {}) },
    };
}

export function findChatMessageById(messageId: string): ChatMessage | undefined {
    return _messagesCache.find(message => message.id === messageId);
}

function findLatestUserPhoto(sessionId: string, before?: ChatMessage): ChatMessage | null {
    // 编辑回复时这一批已经先从缓存里拿掉了，所以按先后比，不按下标找
    const list = before
        ? getSortedSessionMessages(sessionId).filter(message => compareChatMessages(message, before) < 0)
        : getSortedSessionMessages(sessionId);
    for (let i = list.length - 1, seen = 0; i >= 0 && seen < AVATAR_PHOTO_LOOKBACK; i--, seen++) {
        const message = list[i];
        if (message.role === "user" && message.mediaType === "image" && message.mediaUrl && !message.isRetracted) return message;
    }
    return null;
}

function setSessionAvatarOverride(sessionId: string, key: string, ref: string | undefined): void {
    const sessions = loadChatSessions();
    const index = sessions.findIndex(item => item.id === sessionId);
    if (index === -1) return;
    const next = { ...(sessions[index].avatarOverrides || {}) };
    if (ref) next[key] = ref;
    else delete next[key];
    const avatarOverrides = Object.keys(next).length > 0 ? next : undefined;
    sessions[index] = { ...sessions[index], avatarOverrides };
    saveChatSessions(sessions);
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(CHAT_AVATAR_OVERRIDES_CHANGED_EVENT, { detail: { sessionId, avatarOverrides } }));
    }
}

/** 角色写了 [换头像]：换上 {{user}} 最近发的照片，返回那条灰字提示；最近没发过照片就什么都不做、返回 null。
 *  before：只找这条消息之前的照片（编辑回复时用这一批的第一条） */
export function applyCharacterAvatarChange(
    sessionId: string,
    characterId: string,
    actorName: string,
    options?: { before?: ChatMessage },
): { content: string; mediaType: "avatar_change"; mediaData: NonNullable<ChatMessage["mediaData"]> } | null {
    if (!sessionId || !characterId) return null;
    const photo = findLatestUserPhoto(sessionId, options?.before);
    if (!photo) return null;
    const session = loadChatSessions().find(item => item.id === sessionId);
    if (!session) return null;
    const prev = session.avatarOverrides?.[characterId];
    // 这张照片这次打开 app 里已经裁好存过：直接用存好的那张，提示和头像记的才一致
    const photoRef = `${CHAT_MESSAGE_AVATAR_PREFIX}${photo.id}`;
    const ref = materializedAvatarRefs.get(photoRef) || photoRef;
    if (prev !== ref) setSessionAvatarOverride(sessionId, characterId, ref);
    const name = actorName || "对方";
    return {
        content: `${name}更换了头像`,
        mediaType: "avatar_change",
        mediaData: {
            avatarBy: name,
            avatarKey: characterId,
            avatarRef: ref,
            ...(prev ? { avatarPrevRef: prev } : {}),
            avatarSourceId: photo.id,
        },
    };
}

/** 换头像的提示被删了：从新到旧，头像还是那次换上的就换回之前那张（之后又手动换过的不动） */
function revertAvatarChangeNotices(deletedMessages: readonly ChatMessage[]): void {
    const notices = deletedMessages
        .filter(message => message.mediaType === "avatar_change" && message.mediaData?.avatarRef && message.mediaData?.avatarKey)
        .sort(compareChatMessages)
        .reverse();
    for (const raw of notices) {
        const notice = withMaterializedAvatarRefs(raw);
        const key = notice.mediaData!.avatarKey!;
        const current = loadChatSessions().find(item => item.id === notice.sessionId)?.avatarOverrides?.[key];
        if (current !== notice.mediaData!.avatarRef) continue;
        setSessionAvatarOverride(notice.sessionId, key, notice.mediaData!.avatarPrevRef);
    }
}

/** 编辑回复重建时：新内容里还有 [换头像] 就沿用原来那次（不重新挑照片），原来没有的现换；原来有、编辑后没了的换回去 */
function carryAvatarChangeNotices<T extends { mediaType?: ChatMessage["mediaType"]; mediaData?: ChatMessage["mediaData"]; senderCharacterId?: string }>(
    sessionId: string,
    oldMessages: readonly ChatMessage[],
    parts: readonly T[],
    defaultKey: string | undefined,
    before: ChatMessage,
): T[] {
    const old = oldMessages.filter(message => message.mediaType === "avatar_change" && message.mediaData?.avatarRef).map(withMaterializedAvatarRefs);
    const used = new Set<string>();
    const next = parts.map(part => {
        if (part.mediaType !== "avatar_change") return part;
        const key = part.senderCharacterId || defaultKey;
        const match = old.find(message => !used.has(message.id) && (!key || message.mediaData?.avatarKey === key));
        if (match) {
            used.add(match.id);
            return { ...part, mediaData: { ...match.mediaData, ...part.mediaData, avatarRef: match.mediaData?.avatarRef, avatarPrevRef: match.mediaData?.avatarPrevRef, avatarKey: match.mediaData?.avatarKey, avatarSourceId: match.mediaData?.avatarSourceId } };
        }
        if (!key) return part;
        const applied = applyCharacterAvatarChange(sessionId, key, part.mediaData?.avatarBy || "", { before });
        return applied ? { ...part, mediaData: { ...part.mediaData, ...applied.mediaData } } : part;
    });
    revertAvatarChangeNotices(old.filter(message => !used.has(message.id)));
    return next;
}

/** 照片裁好存进图片库以后：会话里的头像、灰字提示里记的「chatmsg:…」都换成图片库 id（照片消息删了头像也还在） */
export function replaceAvatarOverrideRef(oldRef: string, newRef: string): void {
    if (!oldRef || !newRef || oldRef === newRef) return;
    materializedAvatarRefs.set(oldRef, newRef);
    const sessions = loadChatSessions();
    const changedSessions: ChatSession[] = [];
    const nextSessions = sessions.map(session => {
        const overrides = session.avatarOverrides;
        if (!overrides || !Object.values(overrides).includes(oldRef)) return session;
        const avatarOverrides = Object.fromEntries(Object.entries(overrides).map(([key, ref]) => [key, ref === oldRef ? newRef : ref]));
        const next = { ...session, avatarOverrides };
        changedSessions.push(next);
        return next;
    });
    if (changedSessions.length > 0) saveChatSessions(nextSessions);
    const changedMessages: ChatMessage[] = [];
    _messagesCache = _messagesCache.map(message => {
        if (message.mediaType !== "avatar_change" || !message.mediaData) return message;
        const { avatarRef, avatarPrevRef } = message.mediaData;
        if (avatarRef !== oldRef && avatarPrevRef !== oldRef) return message;
        const next = {
            ...message,
            mediaData: {
                ...message.mediaData,
                ...(avatarRef === oldRef ? { avatarRef: newRef } : {}),
                ...(avatarPrevRef === oldRef ? { avatarPrevRef: newRef } : {}),
            },
        };
        changedMessages.push(next);
        return next;
    });
    if (changedMessages.length > 0) dbPutMessages(changedMessages);
    if (typeof window !== "undefined") {
        for (const session of changedSessions) {
            window.dispatchEvent(new CustomEvent(CHAT_AVATAR_OVERRIDES_CHANGED_EVENT, { detail: { sessionId: session.id, avatarOverrides: session.avatarOverrides } }));
        }
    }
}

export function deleteChatMessage(messageId: string) {
    const targetMsg = _messagesCache.find(m => m.id === messageId);
    if (!targetMsg) return;
    const sessionId = targetMsg.sessionId;

    const deletedMessages = expandToolExecutionDeleteSet([targetMsg]);
    const deletedIds = new Set(deletedMessages.map(message => message.id));
    _messagesCache = _messagesCache.filter(message => !deletedIds.has(message.id));
    carryFoldedPanelToRemainingBatch(deletedMessages);
    syncDeletedResponseBatchMetadata(deletedMessages);
    dropUserReactionsOfDeletedNotices(deletedMessages);
    revertAvatarChangeNotices(deletedMessages);
    revertCharacterRetracts(deletedMessages);
    dbDeleteMessagesByIds([...deletedIds]);

    // Recalculate the last message for the session to update the preview
    const lastMsg = getLastVisibleSessionMessage(sessionId);

    const sessions = loadChatSessions();
    const sessIdx = sessions.findIndex(s => s.id === sessionId);
    if (sessIdx !== -1) {
        if (lastMsg) {
            sessions[sessIdx].lastMessageId = lastMsg.id;
            sessions[sessIdx].lastMessagePreview = getChatMessagePreview(lastMsg);
            sessions[sessIdx].updatedAt = lastMsg.createdAt;
        } else {
            sessions[sessIdx].lastMessageId = undefined;
            sessions[sessIdx].lastMessagePreview = "";
        }
        saveChatSessions(sessions);
    }

    dispatchDeletedMessages(deletedMessages);
}

/** Delete a message and all messages after it in the same session. */
export function deleteChatMessagesFrom(messageId: string) {
    const targetMsg = _messagesCache.find(m => m.id === messageId);
    if (!targetMsg) return;
    const sessionId = targetMsg.sessionId;

    const deletedMessages = expandToolExecutionDeleteSet(
        _messagesCache.filter(m => m.sessionId === sessionId && compareChatMessages(m, targetMsg) >= 0),
    );
    const deletedIds = deletedMessages.map(m => m.id);
    const deletedIdSet = new Set(deletedIds);

    _messagesCache = _messagesCache.filter(m => !deletedIdSet.has(m.id));
    syncDeletedResponseBatchMetadata(deletedMessages);
    dropUserReactionsOfDeletedNotices(deletedMessages);
    revertAvatarChangeNotices(deletedMessages);
    revertCharacterRetracts(deletedMessages);
    dbDeleteMessagesByIds(deletedIds);

    const lastMsg = getLastVisibleSessionMessage(sessionId);

    const sessions = loadChatSessions();
    const sessIdx = sessions.findIndex(s => s.id === sessionId);
    if (sessIdx !== -1) {
        if (lastMsg) {
            sessions[sessIdx].lastMessageId = lastMsg.id;
            sessions[sessIdx].lastMessagePreview = getChatMessagePreview(lastMsg);
            sessions[sessIdx].updatedAt = lastMsg.createdAt;
        } else {
            sessions[sessIdx].lastMessageId = undefined;
            sessions[sessIdx].lastMessagePreview = "";
        }
        saveChatSessions(sessions);
    }

    dispatchDeletedMessages(deletedMessages);
}

export function deleteChatMessagesByIds(sessionId: string, messageIds: string[]): number {
    const targetIds = new Set(messageIds);
    if (targetIds.size === 0) return 0;

    const deletedMessages = expandToolExecutionDeleteSet(
        _messagesCache.filter(m => m.sessionId === sessionId && targetIds.has(m.id)),
    );
    const deletedIds = deletedMessages.map(m => m.id);
    if (deletedIds.length === 0) return 0;

    const deletedIdSet = new Set(deletedIds);
    _messagesCache = _messagesCache.filter(m => m.sessionId !== sessionId || !deletedIdSet.has(m.id));
    carryFoldedPanelToRemainingBatch(deletedMessages);
    syncDeletedResponseBatchMetadata(deletedMessages);
    dropUserReactionsOfDeletedNotices(deletedMessages);
    revertAvatarChangeNotices(deletedMessages);
    revertCharacterRetracts(deletedMessages);
    dbDeleteMessagesByIds(deletedIds);
    reindexSessionMessageOrders(sessionId);

    const lastMsg = getLastVisibleSessionMessage(sessionId);
    const sessions = loadChatSessions();
    const sessIdx = sessions.findIndex(s => s.id === sessionId);
    if (sessIdx !== -1) {
        if (lastMsg) {
            sessions[sessIdx].lastMessageId = lastMsg.id;
            sessions[sessIdx].lastMessagePreview = getChatMessagePreview(lastMsg);
            sessions[sessIdx].updatedAt = lastMsg.createdAt;
        } else {
            sessions[sessIdx].lastMessageId = undefined;
            sessions[sessIdx].lastMessagePreview = "";
        }
        saveChatSessions(sessions);
    }

    dispatchDeletedMessages(deletedMessages);
    return deletedIds.length;
}

export function editChatMessage(messageId: string, newContent: string) {
    const msgIdx = _messagesCache.findIndex(m => m.id === messageId);
    if (msgIdx !== -1) {
        _messagesCache[msgIdx] = { ..._messagesCache[msgIdx], content: newContent };
        dbPutMessage(_messagesCache[msgIdx]);

        const sessionId = _messagesCache[msgIdx].sessionId;
        const lastMsg = getLastVisibleSessionMessage(sessionId);

        const sessions = loadChatSessions();
        const sessIdx = sessions.findIndex(s => s.id === sessionId);
        if (sessIdx !== -1 && lastMsg && sessions[sessIdx].lastMessageId === lastMsg.id) {
            sessions[sessIdx].lastMessagePreview = getChatMessagePreview(lastMsg);
            saveChatSessions(sessions);
        }
    }
}

// ── 撤回（两种，见 chat-retract） ──

/** 有消息被撤回 / 还原：聊天窗按这个更新显示（detail.messages 是改完之后的） */
export const CHAT_MESSAGE_RETRACT_CHANGED_EVENT = "chat-message-retract-changed";

function commitRetractChanges(changed: ChatMessage[]): void {
    if (changed.length === 0) return;
    const byId = new Map(changed.map(message => [message.id, message]));
    _messagesCache = _messagesCache.map(message => byId.get(message.id) || message);
    dbPutMessages(changed);

    const sessions = loadChatSessions();
    let sessionsChanged = false;
    for (const sessionId of new Set(changed.map(message => message.sessionId))) {
        const lastMsg = getLastVisibleSessionMessage(sessionId);
        const session = sessions.find(item => item.id === sessionId);
        if (!session || !lastMsg || !byId.has(lastMsg.id) || session.lastMessageId !== lastMsg.id) continue;
        session.lastMessagePreview = getChatMessagePreview(lastMsg);
        sessionsChanged = true;
    }
    if (sessionsChanged) saveChatSessions(sessions);

    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(CHAT_MESSAGE_RETRACT_CHANGED_EVENT, { detail: { messages: changed } }));
    }
}

function withoutRetract(message: ChatMessage): ChatMessage {
    const next = { ...message };
    delete next.isRetracted;
    delete next.retractOpen;
    delete next.retractBatchId;
    delete next.retractQuote;
    return next;
}

/** {{user}} 撤回一条：open = 之后还能点开看；不带就是彻底撤回 */
export function retractChatMessage(messageId: string, options?: { open?: boolean }) {
    const message = _messagesCache.find(m => m.id === messageId);
    if (!message) return;
    commitRetractChanges([{ ...withoutRetract(message), isRetracted: true, ...(options?.open ? { retractOpen: true } : {}) }]);
}

/** 角色往回最多能撤回这么多条，再早的不找 */
const CHARACTER_RETRACT_LOOKBACK = 60;

/** 角色能撤回的自己的消息：正常气泡。钱已经转出去的（红包、转账、代付）和灰字提示不算 */
function isCharacterRetractable(message: ChatMessage): boolean {
    if (message.isRetracted || !isReactableAssistantBubble(message) || isReadingDiscussMessage(message)) return false;
    if (message.mediaType === "avatar_change" || message.mediaType === "memory_write_request") return false;
    if (message.mediaType === "red_packet" || message.mediaType === "transfer" || message.mediaType === "payment_request") return false;
    return !CALL_SYSTEM_TEXT_RE.test(message.content);
}

/**
 * 角色写的 [撤回] / [撤回:原文] 指的是哪条；找不到返回 null。messages 不传就看整个会话。
 * exclude：同一次回复里前面已经认领、还没来得及变灰的那几条
 */
export function findCharacterRetractTarget(
    sessionId: string,
    quote: string,
    options: { sourceId: string; senderCharacterId?: string; messages?: readonly ChatMessage[]; exclude?: ReadonlySet<string> },
): ChatMessage | null {
    // 没写原文时先认准刚发的是哪条，再看能不能撤（刚发的是红包就不撤，不去撤红包前面那条）
    const latestOnly = isLatestRetractQuote(quote);
    const candidates = (options.messages ?? getSortedSessionMessages(sessionId))
        .filter(message => (latestOnly ? !message.isRetracted && isReactableAssistantBubble(message) : isCharacterRetractable(message))
            && !options.exclude?.has(message.id)
            && (!options.senderCharacterId || message.senderCharacterId === options.senderCharacterId))
        .slice(-CHARACTER_RETRACT_LOOKBACK);
    const target = findRetractTarget(candidates, quote, message => (
        message.responseBatchId === options.sourceId || message.responseRoundId === options.sourceId
    ));
    return target && isCharacterRetractable(target) ? target : null;
}

/** 认准了、等着变灰的一条 */
export type ClaimedRetract = { id: string; quote: string };

/** 在写了 [撤回] 的那个位置就认准是哪几条：等后面的话都放出来再找，「刚发的那条」就不是它了 */
export function claimCharacterRetracts(
    sessionId: string,
    quotes: readonly string[] | undefined,
    options: { sourceId: string; senderCharacterId?: string; claimed?: readonly ClaimedRetract[] },
): ClaimedRetract[] {
    const found: ClaimedRetract[] = [];
    for (const quote of quotes || []) {
        const exclude = new Set([...(options.claimed || []), ...found].map(item => item.id));
        const target = findCharacterRetractTarget(sessionId, quote, { ...options, exclude });
        if (target) found.push({ id: target.id, quote });
    }
    return found;
}

/** 角色撤回自己的一条：总是还能点开看的那种 */
export function applyCharacterRetract(messageId: string, quote: string, sourceId: string): void {
    const message = _messagesCache.find(m => m.id === messageId);
    if (!message || message.isRetracted) return;
    commitRetractChanges([{ ...message, isRetracted: true, retractOpen: true, retractBatchId: sourceId, retractQuote: quote }]);
}

/** 写了 [撤回:…] 的那次回复整个被删掉（包括重说）：它撤回过的消息还原 */
function revertCharacterRetracts(deletedMessages: readonly ChatMessage[]): void {
    const sourceIds = new Set<string>();
    for (const message of deletedMessages) {
        if (message.role !== "assistant") continue;
        if (message.responseBatchId) sourceIds.add(message.responseBatchId);
        if (message.responseRoundId) sourceIds.add(message.responseRoundId);
    }
    if (sourceIds.size === 0) return;
    // 那次回复还有别的气泡留着就不动
    for (const message of _messagesCache) {
        if (message.responseBatchId) sourceIds.delete(message.responseBatchId);
        if (message.responseRoundId) sourceIds.delete(message.responseRoundId);
    }
    if (sourceIds.size === 0) return;
    commitRetractChanges(_messagesCache
        .filter(message => message.retractBatchId && sourceIds.has(message.retractBatchId))
        .map(withoutRetract));
}

/**
 * 编辑回复重建以后：
 * - 这次回复以前撤回的更早的消息先还原，再按编辑后的原文重新撤回；
 * - 这一批里被别的回复撤回过的，按原文（对不上就按第几条）搬到新消息上。
 */
function rebuildCharacterRetracts(
    sessionId: string,
    sourceId: string,
    oldMessages: readonly ChatMessage[],
    /** 重建后的消息 id，顺序和 retracts 里的 after 对应 */
    newIds: readonly string[],
    retracts: readonly PendingRetract[],
): void {
    commitRetractChanges(_messagesCache.filter(message => message.retractBatchId === sourceId).map(withoutRetract));

    const carried: ChatMessage[] = [];
    const taken = new Set<string>();
    for (const old of oldMessages) {
        if (!old.isRetracted || old.retractBatchId === sourceId) continue;
        const sender = old.senderCharacterId || "";
        const oldBubbles = oldMessages.filter(m => isReactableAssistantBubble(m) && (m.senderCharacterId || "") === sender);
        const newBubbles = getSortedSessionMessages(sessionId)
            .filter(m => newIds.includes(m.id) && isReactableAssistantBubble(m) && (m.senderCharacterId || "") === sender);
        const target = newBubbles.find(m => !taken.has(m.id) && reactionMatchText(m) === reactionMatchText(old))
            ?? (oldBubbles.length === newBubbles.length ? newBubbles[oldBubbles.indexOf(old)] : undefined);
        if (!target || taken.has(target.id)) continue;
        taken.add(target.id);
        carried.push({
            ...target,
            isRetracted: true,
            retractOpen: old.retractOpen,
            retractBatchId: old.retractBatchId,
            retractQuote: old.retractQuote,
        });
    }
    commitRetractChanges(carried);

    for (const retract of retracts) {
        // 只在这句 [撤回:…] 之前的消息里找
        const sorted = getSortedSessionMessages(sessionId);
        const nextId = newIds[retract.after];
        const end = nextId
            ? sorted.findIndex(message => message.id === nextId)
            : sorted.findIndex(message => message.id === newIds[newIds.length - 1]) + 1;
        const target = findCharacterRetractTarget(sessionId, retract.quote, {
            sourceId,
            senderCharacterId: retract.senderCharacterId,
            messages: sorted.slice(0, Math.max(end, 0)),
        });
        if (target) applyCharacterRetract(target.id, retract.quote, sourceId);
    }
}

export function clearChatSessionMessages(sessionId: string) {
    const deletedMessages = _messagesCache.filter(m => m.sessionId === sessionId);
    _messagesCache = _messagesCache.filter(m => m.sessionId !== sessionId);
    dbDeleteMessagesBySession(sessionId);

    // Update session to remove last message preview
    const sessions = loadChatSessions();
    const sessIdx = sessions.findIndex(s => s.id === sessionId);
    if (sessIdx !== -1) {
        sessions[sessIdx].lastMessageId = undefined;
        sessions[sessIdx].lastMessagePreview = "";
        saveChatSessions(sessions);
    }

    dispatchDeletedMessages(deletedMessages);
}

function dispatchDeletedMessages(messages: ChatMessage[]): void {
    if (typeof window === "undefined" || messages.length === 0) return;
    window.dispatchEvent(new CustomEvent(CHAT_MESSAGES_DELETED_EVENT, { detail: { messages } }));
    for (const message of messages) {
        emitChatPluginEvent("message.deleted", { id: message.id, sessionId: message.sessionId });
    }
}

export type ClearChatSessionToolHistoryResult = {
    deletedMessages: number;
    cleanedMessages: number;
};

function isToolHistoryMessage(msg: ChatMessage): boolean {
    return msg.role === "tool"
        || msg.mediaType === "tool_call"
        || msg.mediaType === "tool_result"
        || msg.mediaType === "tool_notice"
        || !!msg.nativeToolResult;
}

function hasNativeToolReplayMetadata(msg: ChatMessage): boolean {
    return msg.nativeToolCalls !== undefined
        || msg.nativeToolReasoning !== undefined
        || msg.nativeToolOpenRouterReasoningDetails !== undefined;
}

function hasVisibleMessagePayload(msg: ChatMessage): boolean {
    return !!msg.content.trim()
        || !!msg.mediaUrl
        || (!!msg.mediaType && msg.mediaType !== "tool_call" && msg.mediaType !== "tool_result" && msg.mediaType !== "tool_notice")
        || !!msg.statusPanel?.trim()
        || !!msg.innerMonologue?.trim()
        || !!msg.reasoningText?.trim()
        || !!msg.stateValues?.length;
}

export function clearChatSessionToolHistory(sessionId: string): ClearChatSessionToolHistoryResult {
    const sessionMessages = getSortedSessionMessages(sessionId);
    const deletedIds = new Set<string>();
    const cleanedMessages: ChatMessage[] = [];

    for (const msg of sessionMessages) {
        if (isToolHistoryMessage(msg)) {
            deletedIds.add(msg.id);
            continue;
        }

        if (!hasNativeToolReplayMetadata(msg)) continue;

        const cleaned: ChatMessage = { ...msg };
        delete cleaned.nativeToolCalls;
        delete cleaned.nativeToolReasoning;
        delete cleaned.nativeToolOpenRouterReasoningDetails;

        if (msg.role === "assistant" && !hasVisibleMessagePayload(cleaned)) {
            deletedIds.add(msg.id);
            continue;
        }

        cleanedMessages.push(cleaned);
    }

    if (deletedIds.size === 0 && cleanedMessages.length === 0) {
        return { deletedMessages: 0, cleanedMessages: 0 };
    }

    const cleanedById = new Map(cleanedMessages.map(msg => [msg.id, msg]));
    _messagesCache = _messagesCache
        .filter(msg => msg.sessionId !== sessionId || !deletedIds.has(msg.id))
        .map(msg => cleanedById.get(msg.id) || msg);

    if (deletedIds.size > 0) {
        syncDeletedResponseBatchMetadata(sessionMessages.filter(message => deletedIds.has(message.id)));
    }

    if (deletedIds.size > 0) dbDeleteMessagesByIds([...deletedIds]);
    if (cleanedMessages.length > 0) dbPutMessages(cleanedMessages);
    if (deletedIds.size > 0) reindexSessionMessageOrders(sessionId);

    const lastMsg = getLastVisibleSessionMessage(sessionId);
    const sessions = loadChatSessions();
    const sessIdx = sessions.findIndex(s => s.id === sessionId);
    if (sessIdx !== -1) {
        if (lastMsg) {
            sessions[sessIdx].lastMessageId = lastMsg.id;
            sessions[sessIdx].lastMessagePreview = getChatMessagePreview(lastMsg);
            sessions[sessIdx].updatedAt = lastMsg.createdAt;
        } else {
            sessions[sessIdx].lastMessageId = undefined;
            sessions[sessIdx].lastMessagePreview = "";
        }
        saveChatSessions(sessions);
    }

    return { deletedMessages: deletedIds.size, cleanedMessages: cleanedMessages.length };
}

// ── CRUD for App Settings ─────────────────────
export function loadChatAppSettings(): ChatAppSettings {
    if (typeof window === "undefined") return DEFAULT_CHAT_APP_SETTINGS;
    try {
        const raw = kvGet(SETTINGS_KEY);
        return raw ? { ...DEFAULT_CHAT_APP_SETTINGS, ...JSON.parse(raw) } : DEFAULT_CHAT_APP_SETTINGS;
    } catch {
        return DEFAULT_CHAT_APP_SETTINGS;
    }
}

export function saveChatAppSettings(settings: ChatAppSettings) {
    if (typeof window === "undefined") return;
    kvSet(SETTINGS_KEY, JSON.stringify(settings));
    window.dispatchEvent(new CustomEvent(CHAT_APP_SETTINGS_UPDATED_EVENT, { detail: settings }));
}

// --- Follow-up schedule persistence (supports multiple sessions) ---

const FOLLOW_UP_SCHEDULES_KEY = "ai_phone_followup_schedules_v1";
registerKvMigration(SETTINGS_KEY);
registerKvMigration(FOLLOW_UP_SCHEDULES_KEY);

export type FollowUpSchedule = {
    sessionId: string;
    fireAt: number;   // timestamp (ms) when next follow-up should fire
    count: number;     // how many follow-ups already sent
    delaySec?: number; // actual computed delay (for {{delay}} prompt template)
};

export function loadAllFollowUpSchedules(): FollowUpSchedule[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(FOLLOW_UP_SCHEDULES_KEY);
        return raw ? JSON.parse(raw) as FollowUpSchedule[] : [];
    } catch { return []; }
}

function saveAllFollowUpSchedules(schedules: FollowUpSchedule[]): void {
    if (typeof window === "undefined") return;
    kvSet(FOLLOW_UP_SCHEDULES_KEY, JSON.stringify(schedules));
}

export function saveFollowUpSchedule(schedule: FollowUpSchedule): void {
    const all = loadAllFollowUpSchedules();
    const idx = all.findIndex(s => s.sessionId === schedule.sessionId);
    if (idx >= 0) all[idx] = schedule; else all.push(schedule);
    saveAllFollowUpSchedules(all);
}

export function loadFollowUpSchedule(sessionId: string): FollowUpSchedule | null {
    return loadAllFollowUpSchedules().find(s => s.sessionId === sessionId) || null;
}

export function clearFollowUpSchedule(sessionId: string): void {
    saveAllFollowUpSchedules(loadAllFollowUpSchedules().filter(s => s.sessionId !== sessionId));
}

/** Update the mediaData.status of a message (for red packet / transfer interactions). */
export function updateMessageMediaStatus(messageId: string, newStatus: "pending" | "opened" | "received" | "declined") {
    const idx = _messagesCache.findIndex(m => m.id === messageId);
    if (idx !== -1) {
        _messagesCache[idx] = { ..._messagesCache[idx], mediaData: { ..._messagesCache[idx].mediaData, status: newStatus } };
        dbPutMessage(_messagesCache[idx]);
    }
}

/** Update the full mediaData of a message (for group red packet claims, etc.). */
export function updateMessageMediaData(messageId: string, data: ChatMessage["mediaData"]) {
    const idx = _messagesCache.findIndex(m => m.id === messageId);
    if (idx !== -1) {
        _messagesCache[idx] = { ..._messagesCache[idx], mediaData: data };
        dbPutMessage(_messagesCache[idx]);
    }
}

export function updateMessageMediaUrl(messageId: string, mediaUrl: string) {
    const idx = _messagesCache.findIndex(m => m.id === messageId);
    if (idx !== -1) {
        _messagesCache[idx] = { ..._messagesCache[idx], mediaUrl };
        dbPutMessage(_messagesCache[idx]);
    }
}

/**
 * 语音合成结果落库：优先走内存缓存（当前会话可见时同步生效）；缓存里没有
 * （合成期间用户已切走会话）就直接读库改库——合成一次的音频绝不能丢，
 * 丢了就是下一次白花钱的重新合成。
 */
export async function persistMessageVoiceAudio(
    messageId: string,
    mediaUrl: string,
    synthesizedFromText: string,
): Promise<void> {
    const idx = _messagesCache.findIndex(m => m.id === messageId);
    if (idx !== -1) {
        const next = {
            ..._messagesCache[idx],
            mediaUrl,
            mediaData: { ..._messagesCache[idx].mediaData, synthesizedFromText },
        };
        _messagesCache[idx] = next;
        dbPutMessage(next);
        return;
    }
    try {
        const stored = await chatDb.messages.get(messageId);
        if (stored) {
            await chatDb.messages.put({
                ...stored,
                mediaUrl,
                mediaData: { ...stored.mediaData, synthesizedFromText },
            });
        }
    } catch (err) {
        console.warn("[ChatDB] persist voice audio failed:", err);
    }
}

export function updateChatMessage(
    messageId: string,
    patch: Partial<Pick<ChatMessage, "content" | "mediaType" | "mediaUrl" | "mediaData" | "fanwai" | "userReaction">>,
): ChatMessage | null {
    const idx = _messagesCache.findIndex(m => m.id === messageId);
    if (idx === -1) return null;

    _messagesCache[idx] = { ..._messagesCache[idx], ...patch };
    const updated = _messagesCache[idx];
    dbPutMessage(updated);

    const sessions = loadChatSessions();
    const sessIdx = sessions.findIndex(s => s.id === updated.sessionId);
    if (sessIdx !== -1 && sessions[sessIdx].lastMessageId === updated.id) {
        sessions[sessIdx].lastMessagePreview = getChatMessagePreview(updated);
        sessions[sessIdx].updatedAt = updated.createdAt;
        saveChatSessions(sessions);
    }

    emitChatPluginEvent("message.updated", { id: messageId, patch });

    return updated;
}

function replacePhotoDirectiveDescription(
    text: string | undefined,
    oldDescription: string,
    nextDescription: string,
    nextUseReferenceImage?: boolean,
): string | undefined {
    const oldDesc = oldDescription.trim();
    const nextDesc = nextDescription.trim();
    // 原描述必须匹配到具体那一条照片标签才改：一条回复里可能有多张照片，
    // 放宽成"原描述为空也改"会把其它照片的描述一并覆盖。
    if (!text || !oldDesc || !nextDesc) return text;

    let changed = false;
    const withExplicitMode = text.replace(/\[照片[:：]\s*(使用参考图|不使用参考图)\s*[:：]\s*([^\]]+?)\]/g, (full, mode: string, desc: string) => {
        if (desc.trim() !== oldDesc) return full;
        const targetMode = nextUseReferenceImage !== undefined
            ? (nextUseReferenceImage ? "使用参考图" : "不使用参考图")
            : mode;
        if (targetMode === mode && desc.trim() === nextDesc) return full;
        changed = true;
        return `[照片:${targetMode}:${nextDesc}]`;
    });
    if (changed) return withExplicitMode;

    return text.replace(/\[照片[:：]\s*([^\]]+?)\]/g, (full, desc: string) => {
        if (desc.trim() !== oldDesc) return full;
        const targetMode = nextUseReferenceImage !== undefined
            ? (nextUseReferenceImage ? "使用参考图" : "不使用参考图")
            : undefined;
        const replacement = targetMode ? `[照片:${targetMode}:${nextDesc}]` : `[照片:${nextDesc}]`;
        if (replacement === full) return full;
        changed = true;
        return replacement;
    });
}

export function syncChatGeneratedImagePromptText(
    messageId: string,
    oldDescription: string,
    nextDescription: string,
    nextUseReferenceImage?: boolean,
): ChatMessage[] {
    const target = _messagesCache.find(m => m.id === messageId);
    if (!target) return [];

    const changed = new Map<string, ChatMessage>();
    const targetNextRaw = replacePhotoDirectiveDescription(target.rawResponseText, oldDescription, nextDescription, nextUseReferenceImage);
    const targetNextEditable = replacePhotoDirectiveDescription(target.editableResponseText, oldDescription, nextDescription, nextUseReferenceImage);

    if (target.rawResponseText && targetNextRaw && targetNextRaw !== target.rawResponseText && target.responseBatchId) {
        for (const msg of _messagesCache) {
            if (
                msg.sessionId === target.sessionId
                && msg.responseBatchId === target.responseBatchId
                && msg.rawResponseText === target.rawResponseText
            ) {
                changed.set(msg.id, { ...(changed.get(msg.id) || msg), rawResponseText: targetNextRaw });
            }
        }
    }

    if (target.editableResponseText && targetNextEditable && targetNextEditable !== target.editableResponseText && target.responseRoundId) {
        for (const msg of _messagesCache) {
            if (
                msg.sessionId === target.sessionId
                && msg.responseRoundId === target.responseRoundId
                && msg.editableResponseText === target.editableResponseText
            ) {
                changed.set(msg.id, { ...(changed.get(msg.id) || msg), editableResponseText: targetNextEditable });
            }
        }
    }

    if (changed.size === 0) return [];
    _messagesCache = _messagesCache.map(msg => changed.get(msg.id) || msg);
    const updatedMessages = [...changed.values()];
    dbPutMessages(updatedMessages);
    return updatedMessages;
}

/**
 * Replace a single message with multiple parsed parts (for rich media reprocessing).
 * Preserves the original timestamp and metadata; returns the new messages.
 */
export function replaceMessageWithParts(
    originalId: string,
    parts: { content: string; mediaType?: ChatMessage["mediaType"]; mediaData?: ChatMessage["mediaData"] }[],
): ChatMessage[] {
    const idx = _messagesCache.findIndex(m => m.id === originalId);
    if (idx === -1 || parts.length === 0) return [];

    const original = _messagesCache[idx];
    const baseOrder = getStableMessageOrder(original) ?? getNextMessageOrder(original.sessionId);

    // Remove original
    _messagesCache.splice(idx, 1);
    dbDeleteMessage(originalId);

    // Insert parsed parts at the same position, preserving timestamp
    const newMsgs: ChatMessage[] = [];
    for (let i = 0; i < parts.length; i++) {
        const newMsg: ChatMessage = {
            id: `${originalId}_p${i}`,
            sessionId: original.sessionId,
            role: original.role,
            content: parts[i].content,
            mediaType: parts[i].mediaType,
            origin: original.origin,
            mediaData: parts[i].mediaData,
            status: original.status,
            createdAt: original.createdAt,
            order: baseOrder + i * 0.001,
            responseBatchId: original.responseBatchId,
            rawResponseText: original.rawResponseText,
            responseRoundId: original.responseRoundId,
            editableResponseText: original.editableResponseText,
            statusPanel: i === 0 ? original.statusPanel : undefined,
            innerMonologue: i === 0 ? original.innerMonologue : undefined,
            reasoningText: i === 0 ? original.reasoningText : undefined,
            stateValues: i === 0 ? original.stateValues : undefined,
            freshStateValues: i === 0 ? original.freshStateValues : undefined,
            followUpIndex: original.followUpIndex,
            senderCharacterId: original.senderCharacterId,
            senderName: original.senderName,
            senderIdentityId: original.senderIdentityId,
        };
        _messagesCache.splice(idx + i, 0, newMsg);
        dbPutMessage(newMsg);
        newMsgs.push(newMsg);
    }

    carryUserReactions([original], newMsgs);
    reindexSessionMessageOrders(original.sessionId);
    const newIds = new Set(newMsgs.map(msg => msg.id));
    return getSortedSessionMessages(original.sessionId).filter(msg => newIds.has(msg.id));
}

/** 能贴表情的角色消息（双击能弹出来的那种气泡）；拍一拍 / 回应 / 领取这类系统小字、工具调用、只驮面板的空消息都不算 */
const NON_REACTABLE_MEDIA = new Set([
    "poke", "reaction", "tool_call", "tool_result", "tool_notice", "group_admin_notice",
    "accept_red_packet", "decline_red_packet", "accept_transfer", "decline_transfer", "accept_payment_request", "decline_payment_request",
]);
function isReactableAssistantBubble(msg: ChatMessage): boolean {
    if (msg.role !== "assistant" || isCalendarChangeNotice(msg)) return false;
    if (msg.mediaType) return !NON_REACTABLE_MEDIA.has(msg.mediaType);
    return msg.content.trim().length > 0;
}
function reactionMatchText(msg: ChatMessage): string {
    return (msg.content || String(msg.mediaData?.label ?? "")).replace(/\s+/g, "");
}

/**
 * 编辑 / 重新解析时整批消息换了新 id：{{user}} 贴过的表情跟着搬过去（直接改 newMessages 里的对象，调用方随后写库）。
 * 同一个角色的消息里，先找文字一样的那条；找不到就按「第几条气泡」对上，编辑后条数少了就落在最后一条
 * （最后一条已经有搬过去的表情了就不贴）。
 */
function carryUserReactions(oldMessages: readonly ChatMessage[], newMessages: ChatMessage[]): void {
    const reacted = oldMessages.filter(m => m.userReaction && isReactableAssistantBubble(m));
    if (reacted.length === 0) return;
    const taken = new Set<string>();
    const moved = new Map<string, string>();
    for (const old of reacted) {
        const sender = old.senderCharacterId || "";
        const oldBubbles = oldMessages.filter(m => isReactableAssistantBubble(m) && (m.senderCharacterId || "") === sender);
        const newBubbles = newMessages.filter(m => isReactableAssistantBubble(m) && (m.senderCharacterId || "") === sender);
        if (newBubbles.length === 0) continue;
        const text = reactionMatchText(old);
        const target = (text ? newBubbles.find(m => !taken.has(m.id) && reactionMatchText(m) === text) : undefined)
            ?? newBubbles[Math.min(Math.max(oldBubbles.indexOf(old), 0), newBubbles.length - 1)];
        // 那个位置已经有别的表情搬过去了 = 原来那条被合并 / 删掉了，就不贴到别的消息上
        if (!target || taken.has(target.id)) continue;
        target.userReaction = old.userReaction;
        taken.add(target.id);
        moved.set(old.id, target.id);
    }
    // 那条「你回应了XX的消息」灰字也改指新 id，之后取消 / 删提示还能对上
    const changedNotices: ChatMessage[] = [];
    _messagesCache.forEach((msg, idx) => {
        const to = isUserReactionNotice(msg) ? moved.get(msg.mediaData?.reactionTargetId || "") : undefined;
        if (!to) return;
        const next = { ...msg, mediaData: { ...msg.mediaData, reactionTargetId: to } };
        _messagesCache[idx] = next;
        changedNotices.push(next);
    });
    if (changedNotices.length > 0) dbPutMessages(changedNotices);
}

export function replaceResponseBatchWithParts(
    sessionId: string,
    responseBatchId: string,
    rawResponseText: string,
    parts: { content: string; mediaType?: ChatMessage["mediaType"]; mediaData?: ChatMessage["mediaData"] }[],
    options?: {
        statusPanel?: string;
        statusRegionMode?: "custom";
        innerMonologue?: string;
        reasoningText?: string;
        stateValues?: StateValue[];
        freshStateValues?: StateValue[];
        /** 面板挂在第几条（缺省第 0 条；调用方跳过拍一拍/通话留痕这类不显示面板的消息） */
        metaPartIndex?: number;
        toolCallContent?: string;
        /** 编辑后的原文里写的 [撤回:…] */
        retracts?: PendingRetract[];
    },
): ChatMessage[] {
    if (parts.length === 0) return [];

    const batchMessages = _loadAllMessages()
        .filter(m => m.sessionId === sessionId && m.responseBatchId === responseBatchId)
        .sort(compareChatMessages);
    if (batchMessages.length === 0) return [];

    const firstMessage = batchMessages[0];
    const baseOrder = getStableMessageOrder(firstMessage) ?? getNextMessageOrder(sessionId);
    const insertIdx = _messagesCache.findIndex(m => m.id === firstMessage.id);
    if (insertIdx === -1) return [];

    // 角色改日历的那条通知也挂在这一批里。它不是回复正文，编辑重建时原样留着：
    // 记下它前面原来有几条气泡，重建后插回同样的位置（编辑后条数少了就放到这一批最后）
    const keptNotices = batchMessages
        .map((message, index) => ({
            message,
            before: batchMessages.slice(0, index).filter(m => !isCalendarChangeNotice(m)).length,
        }))
        .filter(item => isCalendarChangeNotice(item.message));
    const batchIds = new Set(batchMessages.map(m => m.id));
    const deletedIds = batchMessages.filter(m => !isCalendarChangeNotice(m)).map(m => m.id);
    _messagesCache = _messagesCache.filter(m => !batchIds.has(m.id));
    dbDeleteMessagesByIds(deletedIds);

    const carriedParts = carryAvatarChangeNotices(
        sessionId,
        batchMessages,
        parts,
        firstMessage.senderCharacterId || loadChatSessions().find(item => item.id === sessionId)?.contactId,
        firstMessage,
    );
    const baseTime = new Date(firstMessage.createdAt).getTime();
    const visibleMessages: ChatMessage[] = carriedParts.map((part, index) => ({
        id: createMessageId(),
        sessionId,
        role: firstMessage.role,
        content: part.content,
        mediaType: part.mediaType,
        origin: firstMessage.origin,
        mediaData: part.mediaData,
        status: firstMessage.status,
        createdAt: new Date(baseTime + index).toISOString(),
        order: baseOrder + index * 0.001,
        responseBatchId,
        rawResponseText,
        responseRoundId: firstMessage.responseRoundId,
        editableResponseText: firstMessage.editableResponseText,
        // 云消息身份必须跟着走：丢了它，微信云同步下一轮会把原文当成「还没导入过」
        // 再导一遍，编辑后的版本和原文并存（编辑一次多一条）。
        cloudSync: firstMessage.cloudSync,
        statusPanel: index === (options?.metaPartIndex ?? 0) ? options?.statusPanel : undefined,
        statusRegionMode: index === (options?.metaPartIndex ?? 0) && options?.statusPanel ? options?.statusRegionMode : undefined,
        innerMonologue: index === (options?.metaPartIndex ?? 0) ? options?.innerMonologue : undefined,
        reasoningText: index === (options?.metaPartIndex ?? 0) ? options?.reasoningText : undefined,
        stateValues: index === (options?.metaPartIndex ?? 0) ? options?.stateValues : undefined,
        freshStateValues: index === (options?.metaPartIndex ?? 0) ? options?.freshStateValues : undefined,
        followUpIndex: firstMessage.followUpIndex,
        senderCharacterId: firstMessage.senderCharacterId,
        senderName: firstMessage.senderName,
    }));
    // 通知按原位置插回去，整批重新排一遍先后
    const ordered: ChatMessage[] = [...visibleMessages];
    for (const { message, before } of [...keptNotices].reverse()) {
        ordered.splice(Math.min(before, visibleMessages.length), 0, message);
    }
    const sequenced = ordered.map((message, index) => ({
        ...message,
        createdAt: new Date(baseTime + index).toISOString(),
        order: baseOrder + index * 0.001,
        ...(isCalendarChangeNotice(message) ? { rawResponseText } : {}),
    }));
    const toolCallContent = options?.toolCallContent?.trim();
    const toolCallMessage: ChatMessage | undefined = toolCallContent
        ? {
            id: createMessageId(),
            sessionId,
            role: "assistant",
            content: toolCallContent,
            mediaType: "tool_call",
            status: firstMessage.status,
            createdAt: new Date(baseTime + sequenced.length).toISOString(),
            order: baseOrder + sequenced.length * 0.001,
            responseBatchId,
            responseRoundId: firstMessage.responseRoundId,
            editableResponseText: firstMessage.editableResponseText,
            cloudSync: firstMessage.cloudSync,
            followUpIndex: firstMessage.followUpIndex,
            senderCharacterId: firstMessage.senderCharacterId,
            senderName: firstMessage.senderName,
        }
        : undefined;
    const newMessages = toolCallMessage ? [...sequenced, toolCallMessage] : sequenced;
    carryUserReactions(batchMessages, newMessages);

    _messagesCache.splice(insertIdx, 0, ...newMessages);
    dbPutMessages(newMessages);
    reindexSessionMessageOrders(sessionId);
    rebuildCharacterRetracts(sessionId, responseBatchId, batchMessages, visibleMessages.map(m => m.id), options?.retracts ?? []);

    const lastMsg = getLastVisibleSessionMessage(sessionId);
    const sessions = loadChatSessions();
    const sessIdx = sessions.findIndex(s => s.id === sessionId);
    if (sessIdx !== -1) {
        if (lastMsg) {
            sessions[sessIdx].lastMessageId = lastMsg.id;
            sessions[sessIdx].lastMessagePreview = getChatMessagePreview(lastMsg);
            sessions[sessIdx].updatedAt = lastMsg.createdAt;
        } else {
            sessions[sessIdx].lastMessageId = undefined;
            sessions[sessIdx].lastMessagePreview = "";
        }
        saveChatSessions(sessions);
    }

    // 云同步只认回复正文；日历通知不跟着回写，和以前一样
    dispatchResponseBatchReplaced(sessionId, newMessages.filter(m => !isCalendarChangeNotice(m)), rawResponseText);
    return newMessages;
}

/**
 * 整批回复被编辑重建：这里不能走 CHAT_MESSAGE_PUSHED / CHAT_MESSAGES_DELETED
 * （前者会被当成新消息新建云端对象，后者会把云端原件删掉），所以单独发一个事件，
 * 由云同步侧「就地覆盖同一条云消息」。
 */
function dispatchResponseBatchReplaced(sessionId: string, messages: ChatMessage[], rawResponseText: string): void {
    if (typeof window === "undefined" || messages.length === 0) return;
    window.dispatchEvent(new CustomEvent(CHAT_RESPONSE_BATCH_REPLACED_EVENT, {
        detail: { sessionId, messages, rawResponseText },
    }));
}

export function replaceGroupResponseRound(
    sessionId: string,
    responseRoundId: string,
    editableResponseText: string,
    messages: Array<{
        content: string;
        mediaType?: ChatMessage["mediaType"];
        mediaData?: ChatMessage["mediaData"];
        rawResponseText?: string;
        responseBatchId?: string;
        statusPanel?: string;
        statusRegionMode?: "custom";
        innerMonologue?: string;
        reasoningText?: string;
        stateValues?: StateValue[];
        freshStateValues?: StateValue[];
        senderCharacterId?: string;
        senderName?: string;
    }>,
    retracts: PendingRetract[] = [],
): ChatMessage[] {
    if (messages.length === 0) return [];

    const roundMessages = _loadAllMessages()
        .filter(m => m.sessionId === sessionId && m.responseRoundId === responseRoundId)
        .sort(compareChatMessages);
    if (roundMessages.length === 0) return [];

    const firstMessage = roundMessages[0];
    const baseOrder = getStableMessageOrder(firstMessage) ?? getNextMessageOrder(sessionId);
    const insertIdx = _messagesCache.findIndex(m => m.id === firstMessage.id);
    if (insertIdx === -1) return [];

    const deletedIds = roundMessages.map(m => m.id);
    _messagesCache = _messagesCache.filter(m => !deletedIds.includes(m.id));
    dbDeleteMessagesByIds(deletedIds);

    const carriedMessages = carryAvatarChangeNotices(sessionId, roundMessages, messages, undefined, firstMessage);
    const baseTime = new Date(firstMessage.createdAt).getTime();
    const newMessages: ChatMessage[] = carriedMessages.map((msg, index) => ({
        id: createMessageId(),
        sessionId,
        role: firstMessage.role,
        content: msg.content,
        mediaType: msg.mediaType,
        origin: firstMessage.origin,
        mediaData: msg.mediaData,
        status: firstMessage.status,
        createdAt: new Date(baseTime + index).toISOString(),
        order: baseOrder + index * 0.001,
        responseBatchId: msg.responseBatchId,
        rawResponseText: msg.rawResponseText,
        responseRoundId,
        editableResponseText,
        cloudSync: firstMessage.cloudSync,
        statusPanel: msg.statusPanel,
        statusRegionMode: msg.statusRegionMode,
        innerMonologue: msg.innerMonologue,
        reasoningText: msg.reasoningText,
        stateValues: msg.stateValues,
        freshStateValues: msg.freshStateValues,
        followUpIndex: firstMessage.followUpIndex,
        senderCharacterId: msg.senderCharacterId,
        senderName: msg.senderName,
    }));
    carryUserReactions(roundMessages, newMessages);

    _messagesCache.splice(insertIdx, 0, ...newMessages);
    dbPutMessages(newMessages);
    reindexSessionMessageOrders(sessionId);
    rebuildCharacterRetracts(sessionId, responseRoundId, roundMessages, newMessages.map(m => m.id), retracts);

    const lastMsg = getLastVisibleSessionMessage(sessionId);
    const sessions = loadChatSessions();
    const sessIdx = sessions.findIndex(s => s.id === sessionId);
    if (sessIdx !== -1) {
        if (lastMsg) {
            sessions[sessIdx].lastMessageId = lastMsg.id;
            sessions[sessIdx].lastMessagePreview = getChatMessagePreview(lastMsg);
            sessions[sessIdx].updatedAt = lastMsg.createdAt;
        } else {
            sessions[sessIdx].lastMessageId = undefined;
            sessions[sessIdx].lastMessagePreview = "";
        }
        saveChatSessions(sessions);
    }

    return newMessages;
}

/** Scan messages in reverse to find the most recent stateValues. */
export function getLatestStateValues(sessionId: string): StateValue[] {
    const msgs = loadChatMessages(sessionId);
    for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].stateValues && msgs[i].stateValues!.length > 0) {
            return msgs[i].stateValues!;
        }
    }
    return [];
}

function getStateOwnerCharacterId(
    msg: Pick<ChatMessage, "sessionId" | "senderCharacterId" | "stateValues">,
    sessionsById: Map<string, ChatSession>,
): string | null {
    if (!msg.stateValues || msg.stateValues.length === 0) return null;
    if (msg.senderCharacterId) return msg.senderCharacterId;

    const session = sessionsById.get(msg.sessionId);
    if (!session || session.isGroup) return null;
    return session.contactId || null;
}

function isBeforeStateCutoff(
    msg: Pick<ChatMessage, "createdAt" | "id">,
    before?: Pick<ChatMessage, "createdAt" | "id">,
): boolean {
    if (!before) return true;
    const msgTime = getMessageTimeValue(msg);
    const beforeTime = getMessageTimeValue(before);
    if (msgTime !== beforeTime) return msgTime < beforeTime;
    return msg.id < before.id;
}

/** Scan all direct and group chat messages for a character's latest stateValues. */
export function getLatestCharacterStateValues(
    characterId: string,
    options?: { before?: Pick<ChatMessage, "createdAt" | "id"> },
): StateValue[] {
    if (!characterId) return [];
    const sessionsById = new Map(loadChatSessions().map(session => [session.id, session]));
    const candidates = _loadAllMessages()
        .filter(msg => {
            if (!isBeforeStateCutoff(msg, options?.before)) return false;
            return getStateOwnerCharacterId(msg, sessionsById) === characterId;
        })
        .sort((a, b) => {
            const timeDiff = getMessageTimeValue(b) - getMessageTimeValue(a);
            if (timeDiff !== 0) return timeDiff;
            return b.id.localeCompare(a.id);
        });

    return candidates[0]?.stateValues || [];
}
