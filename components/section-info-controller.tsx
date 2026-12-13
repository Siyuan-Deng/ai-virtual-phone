"use client";

import { useEffect } from "react";

// 给美化留的开口：分区名可以点。
// - <html> 挂上 data-section-info，告诉全局 CSS「点分区名会有反应」
// - 点到分区标题（或聊天信息页的分组本身）时，在它身上切换 data-info-open
// 默认样式不认这两个属性，原生界面没有变化；全局 CSS 可以拿它们做「说明默认收起，点 ⓘ 展开」。
// 页面重新打开时元素是新的，自然又回到收起。
const SECTION_INFO_TARGETS = [
  ".menu-group",
  ".menu-group-desc",
  ".settings-menu-section-title",
  ".appearance-menu-section-title",
].join(", ");

export function SectionInfoController() {
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-section-info", "");

    const handleClick = (event: MouseEvent) => {
      const target = event.target;
      // 只认直接点在标题 / 分组本身上的（含它们的 ::before / ::after），点到里面的行不算
      if (!(target instanceof Element) || !target.matches(SECTION_INFO_TARGETS)) return;
      target.toggleAttribute("data-info-open");
    };

    document.addEventListener("click", handleClick);
    return () => {
      document.removeEventListener("click", handleClick);
      root.removeAttribute("data-section-info");
    };
  }, []);

  return null;
}
