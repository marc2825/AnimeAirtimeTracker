import { createElement, type ComponentType } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { addDays, currentAnimeDate } from "@/domain/time";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { LiveLayout } from "@/components/layout/NowAiring";
import { MonthCalendar } from "@/components/schedule/MonthCalendar";
import { NowLine } from "@/components/schedule/NowLine";
import { ChartExport } from "@/components/stats/ChartExport";
import { WeekdayHourHeatmap } from "@/components/stats/Heatmap";
import { StripTooltip } from "@/components/slots/StripTooltip";
import { CountUp } from "@/components/ui/CountUp";
import { NextAiring } from "../../app/titles/[slug]/NextAiring";
import { Today } from "../../app/Today";

const controls = { CountUp, MonthCalendar, NowLine, ChartExport, WeekdayHourHeatmap, StripTooltip, NextAiring };
const find = (id: string) => document.getElementById(id)!;
const path = location.pathname;
const main = find("main");
createRoot(find("masthead")).render(<SiteHeader />);
const footer = find("footer");
footer.replaceChildren();
createRoot(find("live")).render(<LiveLayout>{createPortal(<SiteFooter />, footer)}</LiveLayout>);

function activate() {
  for (const node of main.querySelectorAll<HTMLElement>("[data-control]")) {
    const name = node.dataset.control as keyof typeof controls;
    const props = JSON.parse(node.dataset.props!, (key, value) => key === "startAt" ? new Date(value) : value);
    if (name === "MonthCalendar") props.today = currentAnimeDate();
    const Control = controls[name] as ComponentType<object>;
    createRoot(node).render(createElement(Control, props));
  }
  for (const element of main.querySelectorAll<HTMLElement>("[data-scroll-end]")) {
    const anchor = () => { element.scrollLeft = element.scrollWidth; };
    anchor();
    void document.fonts.ready.then(anchor);
  }
  for (const form of main.querySelectorAll<HTMLFormElement>("form[role=search]")) {
    form.addEventListener("change", (event) => {
      if ((event.target as Element).closest("[data-autosubmit]")) form.requestSubmit();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const params = new URLSearchParams();
      for (const [key, value] of new FormData(form)) if (typeof value === "string" && value) params.set(key, value);
      location.assign(form.action + (params.size ? "?" + params : ""));
    });
  }
}

function failed() {
  main.removeAttribute("aria-busy");
  const notice = document.createElement("p");
  notice.role = "alert";
  notice.className = "container";
  notice.textContent = "指定した条件のデータを取得できませんでした。再読み込みしてください。";
  main.replaceChildren(notice);
}

async function filter() {
  main.setAttribute("aria-busy", "true");
  main.textContent = "指定条件で読み込み中…";
  const { filteredPage } = await import("./filters");
  main.removeAttribute("aria-busy");
  createRoot(main, { onUncaughtError: failed }).render(filteredPage(path, new URLSearchParams(location.search)));
}

if (document.body.dataset.index && (location.search || (path === "/schedule" && document.body.dataset.day !== currentAnimeDate()))) {
  void filter().catch(failed);
} else {
  activate();
}

if (path === "/" && document.body.dataset.home) {
  const panel = find("onair-title")?.closest("aside");
  if (panel) {
    void fetch(document.body.dataset.home).then(async (response) => {
      if (!response.ok) throw new Error();
      const items = await response.json();
      const container = document.createElement("div");
      container.style.display = "contents";
      panel.replaceWith(container);
      const root = createRoot(container);
      const end = addDays(document.body.dataset.day!, 2);
      const tick = () => root.render(<Today now={new Date()} items={items} unavailable={currentAnimeDate() > end} />);
      tick();
      window.setInterval(tick, 30000);
    }).catch(() => { /* Keep the rendered schedule if the network drops. */ });
  }
}
