"use client";

import { useEffect, useState } from "react";
import { AI_COMPANIES, calendarCells, calendarMonths, type EarningsEvent } from "@/lib/earnings-calendar";

type CalendarData = { from: string; to: string; events: EarningsEvent[] };
const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
const times = { bmo: "盤前", amc: "盤後", unknown: "時間未定" };

export default function AiEarningsPage() {
  const [data, setData] = useState<CalendarData | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/data/ai-earnings", { signal: controller.signal }).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "無法取得資料");
      setData(body);
    }).catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, []);
  return <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
    <div className="mb-8"><p className="text-sm font-semibold tracking-widest text-indigo-600">EARNINGS CALENDAR</p><h1 className="mt-2 text-3xl font-bold text-slate-900">AI 公司財報月曆</h1><p className="mt-3 text-sm leading-6 text-slate-600">查看從今天起至兩個月後（含今天及結束日）AI 相關上市公司的預定財報日期。日期與盤前／盤後時段以美國市場為準，可能變更，請以公司公告為準。</p></div>
    {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-red-700">{error}</div>}
    {!data && !error && <p className="text-slate-500">正在載入財報日期…</p>}
    {data && <section aria-label="財報月曆"><div className="mb-4 flex flex-wrap items-end justify-between gap-2"><h2 className="text-2xl font-semibold">{data.from} 至 {data.to}</h2><span className="text-sm text-slate-500">{data.events.length} 筆財報 · 資料來源：Finnhub</span></div>
      {data.events.length === 0 && <p className="mb-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">目前沒有已列出的財報日期；公司可能尚未公布。</p>}
      {calendarMonths(data.from, data.to).map(({ year, month }) => <div key={`${year}-${month}`} className="mb-6"><h3 className="mb-2 text-lg font-semibold">{year} 年 {month} 月</h3><div className="overflow-x-auto rounded-xl border border-slate-200"><div className="grid min-w-[700px] grid-cols-7 bg-slate-100">{weekdays.map(day => <div key={day} className="p-3 text-center text-sm font-semibold text-slate-600">{day}</div>)}{calendarCells(year, month).map((day, index) => {
        const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        const events = data.events.filter(event => event.date === date);
        return <div key={index} className={`min-h-32 border-r border-t border-slate-200 p-2 ${day && date >= data.from && date <= data.to ? "bg-white" : "bg-slate-50 text-slate-400"}`}>{day && <><span className="text-sm font-semibold text-slate-700">{day}</span><ul className="mt-2 space-y-1">{events.map(event => <li key={event.symbol} className="rounded-md bg-indigo-50 px-2 py-1 text-xs text-indigo-900"><strong>{event.symbol}</strong> <span>{event.name}</span><div className="text-indigo-600">{times[event.time]}</div></li>)}</ul></>}</div>;
      })}</div></div></div>)}<p className="mt-4 text-xs leading-5 text-slate-500">追蹤範圍：{Object.keys(AI_COMPANIES).join("、")}。未顯示的公司或日期不代表沒有財報。</p></section>}
  </main>;
}
