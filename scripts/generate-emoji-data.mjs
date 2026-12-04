#!/usr/bin/env node
// 从 Unicode 官方的 emoji-test.txt 生成表情库 lib/emoji-data.ts。
// 用法：
//   curl -L -o /tmp/emoji-test.txt https://unicode.org/Public/emoji/latest/emoji-test.txt
//   node scripts/generate-emoji-data.mjs /tmp/emoji-test.txt
// 只收 fully-qualified 的；去掉肤色变体（🏻–🏿）和 Component 组；分组顺序照 iPhone 键盘。
// 每个表情记下是第几版 Emoji 加的，手机显示不了新版本的就在面板里藏起来（见 lib/emoji-support.ts）。

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const input = process.argv[2];
if (!input) {
    console.error("用法：node scripts/generate-emoji-data.mjs <emoji-test.txt>");
    process.exit(1);
}

const GROUP_NAMES = {
    "Smileys & Emotion": "表情",
    "People & Body": "人物",
    "Animals & Nature": "动物",
    "Food & Drink": "食物",
    "Activities": "活动",
    "Travel & Places": "旅行",
    "Objects": "物品",
    "Symbols": "符号",
    "Flags": "旗帜",
};
const GROUP_ORDER = ["表情", "人物", "动物", "食物", "活动", "旅行", "物品", "符号", "旗帜"];
const SKIN_TONE = /[\u{1F3FB}-\u{1F3FF}]/u;

const text = readFileSync(input, "utf8");
const fileVersion = text.match(/^# Version: ([\d.]+)/m)?.[1] ?? "?";
const groups = new Map(GROUP_ORDER.map((name) => [name, []]));
const byVersion = new Map();
let currentGroup = null;

for (const line of text.split("\n")) {
    const group = line.match(/^# group: (.+)$/);
    if (group) {
        currentGroup = GROUP_NAMES[group[1].trim()] ?? null;
        continue;
    }
    if (!currentGroup || !line.trim() || line.startsWith("#")) continue;
    const match = line.match(/^([0-9A-F ]+);\s*([\w-]+)\s*#\s*(\S+)\s+E(\d+\.\d+)/);
    if (!match) continue;
    const [, codepoints, status, emoji, versionText] = match;
    if (status !== "fully-qualified" || SKIN_TONE.test(emoji)) continue;
    const version = Number(versionText);
    groups.get(currentGroup).push([emoji, version]);
    const cps = codepoints.trim().split(/\s+/);
    const list = byVersion.get(version) ?? [];
    list.push({ emoji, single: cps.length === 1 });
    byVersion.set(version, list);
}

// 每一版挑一个测试用的：优先单个码位（显示不了时是方框，最好判断），没有就用第一个序列
const versionTests = [...byVersion.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([version, list]) => [version, (list.find((item) => item.single) ?? list[0]).emoji]);

const total = [...groups.values()].reduce((sum, list) => sum + list.length, 0);
const out = [
    `// 自动生成，不要手改：node scripts/generate-emoji-data.mjs <emoji-test.txt>`,
    `// 来源：Unicode emoji-test.txt（Emoji ${fileVersion}），${total} 个，不含肤色变体。`,
    ``,
    `/** 每个分组：emojis 用空格隔开，versions 是对应表情是第几版 Emoji 加的 */`,
    `export type EmojiDataGroup = { name: string; emojis: string; versions: number[] };`,
    ``,
    `export const EMOJI_DATA_VERSION = ${JSON.stringify(fileVersion)};`,
    ``,
    `/** 从新到旧，每版一个测试表情：能画出来的最新一版就是这台设备支持到的版本 */`,
    `export const EMOJI_VERSION_TESTS: Array<[number, string]> = ${JSON.stringify(versionTests)};`,
    ``,
    `export const EMOJI_DATA_GROUPS: EmojiDataGroup[] = [`,
    ...GROUP_ORDER.map((name) => {
        const list = groups.get(name);
        return `    { name: ${JSON.stringify(name)}, emojis: ${JSON.stringify(list.map(([e]) => e).join(" "))}, versions: ${JSON.stringify(list.map(([, v]) => v))} },`;
    }),
    `];`,
    ``,
];

const target = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "emoji-data.ts");
writeFileSync(target, out.join("\n"));
console.log(`Emoji ${fileVersion}: ${total} 个 →`, target);
for (const name of GROUP_ORDER) console.log(`  ${name} ${groups.get(name).length}`);
console.log("  测试：", versionTests.map(([v, e]) => `${v}${e}`).join(" "));
