// lib/lyrics.ts — 歌词解析（全屏播放器和悬浮球歌词共用）

export type LyricLine = { time: number; text: string };

/** plain：一个时间都没有的纯文字歌词，每行 time 都是 -1 */
export type ParsedLyrics = { lines: LyricLine[]; plain: boolean };

export function parseLyrics(lrc: string | undefined | null): ParsedLyrics {
    if (!lrc) return { lines: [], plain: false };
    const lines: LyricLine[] = [];
    for (const line of lrc.split("\n")) {
        // 一行前面可能挂好几个时间（副歌重复那种 [00:12.00][01:30.00]歌词）
        const stamps = line.match(/^(\s*\[\d+:\d+(?:\.\d+)?\])+/);
        if (!stamps) continue;
        const text = line.slice(stamps[0].length).trim();
        for (const stamp of stamps[0].matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)) {
            lines.push({ time: parseInt(stamp[1], 10) * 60 + parseFloat(stamp[2]), text });
        }
    }
    if (lines.length === 0) {
        // 一个时间都没有：当纯文字整段显示（去掉 [ti:] [ar:] 这种标签行）
        const plain = lrc.split("\n").map(line => line.trim()).filter(line => !/^\[[a-z]+:.*\]$/i.test(line));
        while (plain.length > 0 && !plain[0]) plain.shift();
        while (plain.length > 0 && !plain[plain.length - 1]) plain.pop();
        return { lines: plain.map(text => ({ time: -1, text })), plain: plain.length > 0 };
    }
    lines.sort((a, b) => a.time - b.time);
    return { lines, plain: false };
}

/** 唱到第几行：最后一个已经开始的；还没开始唱是 -1 */
export function findActiveLyricIndex(lines: { time: number }[], currentTime: number): number {
    for (let i = lines.length - 1; i >= 0; i--) {
        if (currentTime >= lines[i].time) return i;
    }
    return -1;
}

/** 悬浮歌词用的行：空行去掉；同一个时间挂两行的（原文 + 翻译）并成一行 */
export type FloatLyricLine = { time: number; text: string; sub?: string };

export function toFloatLyricLines(parsed: ParsedLyrics): FloatLyricLine[] {
    if (parsed.plain) return [];
    const out: FloatLyricLine[] = [];
    for (const line of parsed.lines) {
        if (!line.text) continue;
        const last = out[out.length - 1];
        if (last && last.time === line.time) {
            if (!last.sub && line.text !== last.text) last.sub = line.text;
            continue;
        }
        out.push({ time: line.time, text: line.text });
    }
    return out;
}

/** 这一句唱了多少（0-1）。歌词文件只有每句的开始时间，句内进度按字数和到下一句的间隔估 */
export function estimateLyricProgress(lines: FloatLyricLine[], idx: number, currentTime: number): number {
    const line = lines[idx];
    if (!line) return 0;
    const cjk = (line.text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) || []).length;
    const words = line.text.replace(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g, " ").split(/\s+/).filter(Boolean).length;
    const spoken = 1.2 + cjk * 0.42 + words * 0.5;
    const next = lines[idx + 1];
    const span = Math.max(0.3, next ? Math.min(next.time - line.time, spoken) : spoken);
    return Math.max(0, Math.min(1, (currentTime - line.time) / span));
}
