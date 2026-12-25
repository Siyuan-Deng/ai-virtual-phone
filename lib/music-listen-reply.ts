// lib/music-listen-reply.ts
// 「一起听」里我说了话、点星星要的回复：和聊天 App 带一样的东西——预设、双方人设、世界书、正则、
// 记忆、日程、最近的聊天，只把聊天的输出格式换成一起听自己的。
// TA 自己冒的短评不走这里（见 music-listen-together.ts）。

import { resolveMusicApiConfig, resolveMusicBinding, resolveMusicUserIdentities } from "./app-api-binding";
import { buildCalendarScheduleMarker, getCurrentCalendarScheduleForPrompt } from "./calendar-storage";
import { getWeekStartIso } from "./calendar-utils";
import { buildCharacterTimeContext } from "./character-time";
import type { Character } from "./character-types";
import { sendLLMRequestPreferStream } from "./chat-engine";
import { applyOutputRegex, assemblePromptPayload, type LLMMessage } from "./llm-prompt-assembler";
import { MacroEngine } from "./macro-engine";
import { formatCoreMemories, formatLongTermMemories } from "./memory-injector";
import { retrieveCoreMemoriesForPrompt, retrieveMemoriesForPrompt } from "./memory-service";
import { loadMemoryConfig } from "./memory-storage";
import { withoutMirroredBubbles } from "./music-listen-chat";
import { buildMoodBlock, buildSongContext, type ListenBubble } from "./music-listen-together";
import type { MusicTrack } from "./music-storage";
import { formatPromptTimestamp, getPromptTimestampOptionsForTimeContext, resolvePromptTimeAware } from "./prompt-time";
import { stripStateAndInnerForPrompt } from "./prompt-sanitizer";
import { joinUserIdentityNames, loadPresets, loadRegexes, loadWorldBooks } from "./settings-storage";
import { prepareShortTermContext } from "./short-term-assembler";

/**
 * 预设和正则按标签筛，标签得全对上才算：只写了「聊天」的（文风之类）会带上；
 * 聊天的输出格式写的是「聊天 + 文字 / 语音 / 线下…」，对不全，不会混进来。
 */
const LISTEN_TAGS = ["chat", "music"];

export type ListenReplyParams = {
    character: Character;
    track: MusicTrack;
    /** 还没回的那几条，旧 → 新；空的就是让 TA 接着说 */
    asked: ListenBubble[];
    /** 这几条之前聊过的，旧 → 新 */
    earlier: ListenBubble[];
    signal?: AbortSignal;
};

/** 一行一条，和聊天一样可以连着发几条 */
export type ListenReplyResult = { lines: string[]; error?: string };

const ACTION_LINE_RE = /^(?:（[^（）]*）|\([^()]*\)|【[^【】]*】|\*[^*]+\*)$/;

/** 把模型给的拆成一条条：去掉思维链、状态栏、图片红包这类格式和自己的名字，字数不截 */
export function splitListenReply(raw: string, characterName: string): string[] {
    const lines = stripStateAndInnerForPrompt(raw)
        .replace(/<(think|thinking|thought|summary)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
        .replace(/^[\s\S]*<\/(?:think|thinking|thought)>/i, "")    // 开头那半截标签写在预设里
        .replace(/```[a-z]*/gi, "")
        .replace(/\[语音[^\[\]：:]*[：:]([^\[\]]*)\]/g, "$1")
        .replace(/\[[^\[\]\n：:]{1,12}[：:][^\[\]]*\]/g, "")
        .replace(/<\/?[a-z\u4e00-\u9fa5][^<>\n]*>/gi, "")
        .split(/\n+/)
        .map(line => {
            const text = line.replace(/\*\*/g, "").trim();
            const named = characterName && text.startsWith(characterName) && /^\s*[：:]/.test(text.slice(characterName.length));
            const own = named ? text.slice(characterName.length).replace(/^\s*[：:]\s*/, "") : text;
            return own.replace(/^「([^「」]*)」$|^“([^“”]*)”$|^"([^"]*)"$/, (_, a, b, c) => a ?? b ?? c ?? "").trim();
        })
        .filter(Boolean);
    const spoken = lines.filter(line => !ACTION_LINE_RE.test(line));
    return spoken.length > 0 ? spoken : lines;
}

/** 一起听里说过的话按真正的对话轮次放：TA 说的是 assistant，其他人是 user。人多就写上名字 */
function buildRoomTurns(
    bubbles: ListenBubble[],
    characterId: string,
    userName: string,
    withNames: boolean,
    stamp: (at: number) => string,
): LLMMessage[] {
    const turns: LLMMessage[] = [];
    let lastStamp = "";
    for (const bubble of bubbles) {
        const own = bubble.kind !== "user" && bubble.characterId === characterId;
        const role = own ? "assistant" as const : "user" as const;
        const speaker = withNames && !own ? `${bubble.kind === "user" ? userName : bubble.characterName}：` : "";
        const time = stamp(bubble.at);
        const last = turns[turns.length - 1];
        const text = `${time && (time !== lastStamp || last?.role !== role) ? `${time}\n` : ""}${speaker}${bubble.text}`;
        lastStamp = time;
        if (last?.role === role) last.content = `${last.content}\n${text}`;
        else turns.push({ role, content: text, _debugMeta: { marker: "一起听" } });
    }
    return turns;
}

async function buildListenReplyMessages(params: ListenReplyParams) {
    const { character, track, asked, earlier } = params;
    const slot = resolveMusicBinding(character.id);
    const presets = loadPresets();
    const preset = presets.find(item => item.id === slot.presetId) ?? presets.find(item => item.builtIn) ?? null;
    const allWorldBooks = loadWorldBooks();
    const worldBooks = (slot.worldBookIds ?? []).flatMap(id => allWorldBooks.find(book => book.id === id) ?? []);
    const allRegexes = loadRegexes();
    const regexes = (slot.regexIds ?? []).flatMap(id => allRegexes.find(regex => regex.id === id) ?? []);
    const userIdentities = resolveMusicUserIdentities(character.id);
    const userName = joinUserIdentityNames(userIdentities);

    const now = new Date();
    const timeAware = resolvePromptTimeAware();
    const timeContext = buildCharacterTimeContext(character.timeZone, now);
    const promptTimestampOptions = getPromptTimestampOptionsForTimeContext(timeContext);
    const memConfig = loadMemoryConfig();
    const recent = prepareShortTermContext(character.id, "music", {
        userName,
        chatAsHistory: true,
        promptTimestampOptions,
        budgetAppId: "chat",
    });
    const room = [...earlier, ...asked];
    // 开了同步的话，屏幕上这几条在聊天记录里也有一份，去掉
    const history = withoutMirroredBubbles(recent.truncatedHistory, room);
    const historyIndex = new Map(history.map((message, index) => [message.id, index]));
    const activation = [recent.wbActivationContext, track.title, track.artist, ...room.slice(-10).map(bubble => bubble.text)]
        .filter(Boolean).join("\n");
    const [memories, coreMemories] = await Promise.all([
        retrieveMemoriesForPrompt(character.id, activation, memConfig).catch(() => null),
        retrieveCoreMemoriesForPrompt(character.id, memConfig).catch(() => null),
    ]);

    const messages = assemblePromptPayload({
        character,
        history,
        preset,
        worldBooks,
        regexes,
        userIdentity: userIdentities[0] ?? null,
        userIdentities,
        appId: "music",
        appTags: LISTEN_TAGS,
        scheduleSummary: buildCalendarScheduleMarker("character", character.id, getWeekStartIso(now)),
        currentSchedule: getCurrentCalendarScheduleForPrompt("character", character.id, now),
        coreMemories: coreMemories ? formatCoreMemories(coreMemories) : "",
        longTermMemories: memories ? formatLongTermMemories(memories) : "",
        worldBookActivationContext: activation,
        recentBlocks: history.length > 0 ? recent.recentBlocks : recent.recentBlocks.filter(block => block.content),
        unifiedRecentItems: recent.unifiedRecentItems.flatMap(item => {
            if (item.kind !== "history") return item;
            const index = historyIndex.get(recent.truncatedHistory[item.historyIndex].id);
            return index === undefined ? [] : { ...item, historyIndex: index };
        }),
        timeContext,
        promptTimestampOptions,
        timeAware,
    });

    const name = character.name || "这个角色";
    const others = [...new Set(room.filter(bubble => bubble.kind !== "user" && bubble.characterId !== character.id).map(bubble => bubble.characterName))];
    const mood = buildMoodBlock(character.id, track.id, false);
    messages.push({
        role: "system",
        content: [
            "<listening_together>",
            `上面是你们之前的聊天和经历。现在${userName}和你开着「一起听」，同时听着一首歌，边听边在里面发消息。`,
            ...(others.length > 0 ? [`一起听的还有${others.join("、")}，别人说的话前面写着名字。`] : []),
            ...(timeAware ? [timeContext.timeContext] : []),
            "",
            ...buildSongContext(character, track),
            ...(mood ? ["【听歌记忆】", mood, ""] : []),
            "下面是你们在「一起听」里说的话。",
            "</listening_together>",
        ].join("\n"),
        _debugMeta: { marker: "一起听·场景" },
    });
    const stamp = (at: number) => timeAware ? formatPromptTimestamp(new Date(at).toISOString(), promptTimestampOptions) : "";
    messages.push(...buildRoomTurns(room, character.id, userName, others.length > 0, stamp));
    messages.push({
        role: "system",
        content: [
            "<listening_together_reply>",
            asked.length > 0
                ? `你是${name}，接着${userName}刚说的话回。按你的人设、你们的关系和之前聊过的事说话，语气和你们平时发消息一样。`
                : `你是${name}，${userName}还没再说话，你接着说。按你的人设、你们的关系和之前聊过的事说话，语气和你们平时发消息一样。`,
            "可以连着发 1~4 条，一行一条，长短随内容，不用每次都发满。",
            "话题跟着对方走，不用每句都扯回歌上；你自己说过的话别再说一遍。",
            "这里只能发文字：只写你发出去的话，不写动作、神态、旁白和自己的名字，也不用图片、语音、表情包、红包、状态栏、内心这些格式。",
            "</listening_together_reply>",
        ].join("\n"),
        _debugMeta: { marker: "一起听·怎么回" },
    });
    return { messages, preset, regexes, userName };
}

export async function generateListenReply(params: ListenReplyParams): Promise<ListenReplyResult> {
    const { character } = params;
    const apiConfig = resolveMusicApiConfig(character.id);
    if (!apiConfig) return { lines: [], error: "这个角色还没有绑定 API 配置。" };
    try {
        const { messages, preset, regexes, userName } = await buildListenReplyMessages(params);
        if (params.signal?.aborted) return { lines: [] };
        const raw = await sendLLMRequestPreferStream(
            apiConfig,
            preset,
            messages,
            regexes,
            { characterName: `一起听:${character.name}`, userName },
            { appId: "music", appTags: LISTEN_TAGS, characterId: character.id, skipOutputRegex: true, signal: params.signal },
        );
        const cleaned = applyOutputRegex(raw, regexes, { macroEngine: new MacroEngine(character.name, userName), activeTags: LISTEN_TAGS });
        const lines = splitListenReply(cleaned, character.name);
        return lines.length > 0 ? { lines } : { lines, error: "模型没有给出可用回复。" };
    } catch (error) {
        return { lines: [], error: error instanceof Error ? error.message : String(error) };
    }
}
