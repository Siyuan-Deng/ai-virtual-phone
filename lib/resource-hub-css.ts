import { kvGet } from "@/lib/kv-db";

// 资源集市自己的 CSS。日间这份存在 kv；别的搭配（夜间……）各存一份在搭配里，
// 格子是 lib/night-mode 的 nightSlotKeys.resourceHub。编辑框在 components/resource-hub/hub-css-editor。

/** 日间那份 */
export const RESOURCE_HUB_CSS_KEY = "resource-hub-custom-css";
/** 方案库里集市 CSS 的分类 */
export const RESOURCE_HUB_CSS_SCHEME_TARGET = "resource_hub";

export function loadResourceHubCss(): string {
    return kvGet(RESOURCE_HUB_CSS_KEY) || "";
}
