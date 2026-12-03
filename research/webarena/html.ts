/**
 * A static HTML report of a run directory: DIR/index.html and one page per task in its folder (DIR/ID/ID.html), with
 * the host agent's overall plan (`host_plan`), Jev's plan, every step, its screenshot (a run made with
 * WEBHAND_SCREENSHOTS=1), and links to the task's files. The screens are slides side by side, one to a width, each
 * followed by what the log holds before the next one, and each with its attempt-local number above it: 0 for the first
 * screen and 1 onward for actions. A task's page links only within its folder, apart from the way back to the index.
 *
 * Of eval_result.json only the top-level score and status are shown (through report.ts); the file is linked, for a
 * person to open. Where a run went wrong is not judged here: DIR/notes.json, written by whoever looked at the
 * logs, adds that, including which step met each item of a plan. Everything from the logs is page text or model output, so it is escaped.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { readJsonLines } from "../../src/core/fs.ts";
import type { WebArenaConfig } from "./config.ts";
import { summarizeRunDir } from "./report.ts";
import { WebArenaError } from "./sites.ts";

// biome-ignore lint/suspicious/noExplicitAny: log lines are untyped JSON.
type Event = Record<string, any>;

/** What a person or the host agent found in one task's records. */
interface Note {
  /** The last step that went as planned; the steps after it are marked. Left out when no step went wrong. */
  ok_until?: number;
  /** One line: where and how it went wrong. */
  summary: string;
  detail?: string;
  plan?: PlanCheck[];
}

/** Whether one item of an attempt's plan was met, and on which slide: a step's number, or "再" for the restart screen. */
interface PlanCheck {
  attempt: number;
  item: number;
  state: keyof typeof STATES;
  step?: number | "再";
  evidence?: string;
}

const STATES = { met: "達成", unmet: "未達", unknown: "未確認" };

type Row = ReturnType<typeof summarizeRunDir>["tasks"][number];

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => ENTITIES[c]);
const e = escapeHtml;
const firstLine = (value: unknown) =>
  String(value ?? "")
    .trim()
    .split("\n")[0]
    .trim()
    .slice(0, 100);
const failed = (row: Row) => !(row.eval_status === "success" || (row.eval_status === null && row.score === 1));
const scoreText = (row: Row) =>
  row.eval_status === null && row.score === null ? "未採点" : `${row.eval_status ?? "?"} (score ${row.score ?? "?"})`;

const CSS = `:root{--bg:#fff;--fg:#1c1c1c;--mute:#666;--line:#ddd;--ok:#2e7d32;--bad:#c62828;--after:#777}
@media (prefers-color-scheme:dark){:root{--bg:#161616;--fg:#e8e8e8;--mute:#999;--line:#333;--ok:#6fcf75;--bad:#ff7b72}}
body{background:var(--bg);color:var(--fg);font:14px/1.6 system-ui,sans-serif;max-width:1200px;margin:0 auto;padding:16px}
a{color:inherit}table{border-collapse:collapse;width:100%}td,th{border:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
.wrap{overflow-x:auto}.mute{color:var(--mute)}code{word-break:break-all}img{display:block;max-width:100%;max-height:calc(100vh - 190px);border:1px solid var(--line)}
.box,.event,.step{border:1px solid var(--line);border-radius:4px;padding:8px 12px;margin:10px 0}.event{border-style:dashed}
.step{border-left:5px solid var(--line)}.step.ok{border-left-color:var(--ok)}.step.problem{border-left-color:var(--bad)}.step.after{border-left-color:var(--after)}
.strip a{display:inline-block;min-width:26px;text-align:center;border:1px solid var(--line);border-radius:3px;margin:2px;text-decoration:none;font-size:12px}
.strip a.ok{border-color:var(--ok)}.strip a.problem{border-color:var(--bad);color:var(--bad)}
.met{color:var(--ok);font-weight:bold}.unmet{color:var(--bad);font-weight:bold}.unknown{color:var(--mute)}
.strip a[aria-current]{background:var(--fg);color:var(--bg);font-weight:bold}
body.task{max-width:1600px}.nav{position:sticky;top:0;background:var(--bg);display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center;padding:6px 0;z-index:1}
.attempt-plans{flex-basis:100%;max-height:min(35vh,280px);overflow-y:auto}.attempt-plan[hidden]{display:none}
.attempt-strips{display:flex;flex-wrap:wrap;gap:4px 14px;flex-basis:100%}.attempt-strip{display:flex;align-items:center;gap:4px}
.attempt-strip .strip{margin:0}.attempt-label{white-space:nowrap;font-weight:bold}
.nav button{font:inherit;padding:4px 16px;cursor:pointer}.slider{display:flex;align-items:flex-start;overflow-x:auto;scroll-snap-type:x mandatory}
.slide{flex:0 0 100%;min-width:0;box-sizing:border-box;scroll-snap-align:start;padding:0 4px}.slide>:first-child{margin-top:0}.slide p{margin:4px 0}`;

/**
 * The buttons and the arrow keys move one slide, and the number of the slide on screen is marked; without scripts the
 * slider still scrolls sideways.
 */
const SLIDER_SCRIPT = `<script>
const slider = document.querySelector(".slider");
const at = () => Math.round(slider.scrollLeft / slider.clientWidth);
const show = () => {
  const slide = slider.children[at()];
  const id = slide?.id;
  const attempt = slide?.dataset.attempt;
  for (const a of document.querySelectorAll(".nav .strip a")) {
    if (a.hash === "#" + id) a.setAttribute("aria-current", "step");
    else a.removeAttribute("aria-current");
  }
  for (const plan of document.querySelectorAll(".attempt-plan")) {
    plan.hidden = plan.dataset.planAttempt !== attempt;
  }
};
// A jump to a slide stops below the numbers, which stay on screen.
const fit = () => {
  const height = document.querySelector(".nav").offsetHeight + "px";
  for (const slide of slider.children) slide.style.scrollMarginTop = height;
};
const move = (by) => { slider.scrollLeft = (at() + by) * slider.clientWidth; };
for (const button of document.querySelectorAll("[data-move]")) button.onclick = () => move(Number(button.dataset.move));
addEventListener("keydown", (event) => {
  const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!by || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  move(by);
});
slider.addEventListener("scroll", show);
addEventListener("resize", () => { fit(); show(); });
fit();
show();
</script>`;

const NOTICE = `<p class="mute">表示ステップ番号は試行ごとに 0 から始まります(実行ログの通し番号とは異なります)。ステップの色分けと判定は notes.json に書かれた内容で、実行ログを調べた人またはエージェントの推定です(notes.json がないタスクは判定なし)。eval_result.json は採点と状態だけを表示し、中身は読んでいません。画像には入力値が写り、HAR には Cookie が含まれるため、共有しないでください。</p>`;

const page = (title: string, body: string, kind = "") =>
  `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(title)}</title><style>${CSS}</style></head><body class="${kind}">${body}</body></html>\n`;

function readNotes(file: string): Record<string, Note> {
  if (!existsSync(file)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new WebArenaError(`Invalid notes file ${file}: ${(error as Error).message}`);
  }
  const notes = Object.entries((parsed ?? {}) as Record<string, Note>);
  const bad = notes.find(([, note]) => typeof note?.summary !== "string");
  if (bad) throw new WebArenaError(`Invalid notes file ${file}: task ${bad[0]} needs a "summary" string`);
  const badPlan = notes.find(
    ([, note]) =>
      note.plan !== undefined &&
      !(Array.isArray(note.plan) && note.plan.every((x) => x && Object.hasOwn(STATES, x.state))),
  );
  if (badPlan) {
    throw new WebArenaError(
      `Invalid notes file ${file}: task ${badPlan[0]} needs "plan" as a list with "state" ${Object.keys(STATES).join("|")}`,
    );
  }
  return Object.fromEntries(notes);
}

/** How a step is coloured: by the note's ok_until, else not at all. */
function mark(step: number, note: Note | undefined, firstBad: number | undefined): "ok" | "problem" | "after" | "" {
  if (note?.ok_until === undefined) return "";
  if (step <= note.ok_until) return "ok";
  return step === firstBad ? "problem" : "after";
}

const MARK_LABEL = { ok: "想定どおり", problem: "ずれ", after: "ずれの後", "": "" };

function eventText(x: Event): string | null {
  if (x.type === "escalation") return `停止: ${x.reason} — ${x.detail}`;
  if (x.type === "attempt_end") return `試行 ${x.attempt} 終了: ${x.outcome} — ${x.reason}`;
  if (x.type === "answer") return `エージェントが回答して続行(${x.after} の後)`;
  if (x.type === "not_visible") return `Jev: 必要な要素が一覧にない(${x.wanted})`;
  if (x.type === "repeat_refused") return `繰り返しのクリックを実行しなかった: ${x.target}`;
  if (x.type === "run_end") return `終了: ${x.status} — ${x.reason}`;
  if (x.type === "webarena_error_details") return `エラーの申告理由(回答には含めない): ${x.error_details}`;
  return null;
}

const OWNERS: Record<string, string> = { agent: "ホスト LLM", jev: "Jev", extract: "extract", person: "人" };

/** Escaped text of a `host_plan` field, which may not have the type the contract names. */
const field = (value: unknown) => e(typeof value === "object" && value !== null ? JSON.stringify(value) : value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function stageRow(stage: unknown, index: number): string {
  const x = (typeof stage === "object" && stage !== null ? stage : { what: stage }) as Event;
  const owner = typeof x.owner === "string" && Object.hasOwn(OWNERS, x.owner) ? OWNERS[x.owner] : field(x.owner ?? "-");
  const ends = [
    x.done_when ? `完了条件: ${field(x.done_when)}` : "",
    x.output ? `出力: ${field(x.output)}` : "",
  ].filter(Boolean);
  return `<tr><td>${index + 1}</td><td>${owner}</td><td>${field(x.what ?? "-")}</td><td>${ends.join("<br>") || "-"}</td></tr>`;
}

/** Every overall plan the host agent recorded, oldest first: a later one is the updated version. */
function hostPlanHtml(plans: Event[]): string {
  const title = "<h2>全体計画(ホスト)</h2>";
  if (!plans.length) return `${title}<p class="mute">記録なし(この実行ではホストの全体計画が記録されていません)</p>`;
  const boxes = plans.map((x, index) => {
    const version =
      plans.length === 1 ? "" : ` — ${index + 1} / ${plans.length}${index === plans.length - 1 ? "(最新)" : ""}`;
    const reason = x.reason ? `<p>再計画の理由: ${field(x.reason)}</p>` : "";
    const requirements = list(x.requirements);
    const needs = requirements.length
      ? `<p>要件</p><ul>${requirements.map((one) => `<li>${field(one)}</li>`).join("")}</ul>`
      : "";
    const stages = list(x.stages);
    const table = stages.length
      ? `<div class="wrap"><table><tr><th>番号</th><th>担当</th><th>段階</th><th>完了条件・出力</th></tr>${stages.map(stageRow).join("")}</table></div>`
      : '<p class="mute">段階の記録なし</p>';
    return `<div class="box host-plan"><b>全体計画(試行 ${field(x.attempt ?? "?")})${version}</b>${reason}${needs}${table}</div>`;
  });
  return `${title}${boxes.join("")}`;
}

/**
 * The index's cell: the number of stages in the latest overall plan that has any (a replan may record requirements
 * only), and how many plans were recorded.
 */
function hostPlanCell(plans: Event[]): string {
  if (!plans.length) return '<span class="mute">記録なし</span>';
  const staged = plans.findLast((x) => list(x.stages).length);
  const count = `${list(staged?.stages).length} 段階`;
  return plans.length === 1 ? count : `${count}(記録 ${plans.length} 件)`;
}

const stepKey = (attempt: number, step: number) => `${attempt}/${step}`;

/** The id of the attempt-local slide a check points at. Log step numbers remain global. */
const slideId = (check: PlanCheck, localSteps: Map<string, number>) => {
  if (check.step === undefined) return null;
  const step = check.step === "再" ? 0 : (localSteps.get(stepKey(check.attempt, check.step)) ?? check.step);
  return `s${check.attempt}-${step}`;
};

/** An attempt's plan: a table with each item's verdict when the note has checks for it, else the list as written. */
function planHtml(x: Event, checks: PlanCheck[], ids: Set<string>, localSteps: Map<string, number>): string {
  const items: string[] = (x.steps ?? []).map((s: unknown) => String(s).replace(/^\d+\. /, ""));
  const mine = checks.filter((check) => check.attempt === x.attempt);
  const reason = x.reason ? `<p>再計画の理由: ${e(x.reason)}</p>` : "";
  const title = `<b>計画(試行 ${e(x.attempt)})</b>${reason}`;
  if (!mine.length) return `<div class="event">${title}<ol>${items.map((s) => `<li>${e(s)}</li>`).join("")}</ol></div>`;
  const rows = items.map((item, index) => {
    const check = mine.find((one) => one.item === index + 1);
    const [what, ...condition] = item.split(/;\s*done when\s+/i);
    const id = check ? slideId(check, localSteps) : null;
    const checkedStep =
      check?.step === undefined
        ? "-"
        : check.step === "再"
          ? 0
          : (localSteps.get(stepKey(check.attempt, check.step)) ?? check.step);
    const label = e(checkedStep);
    const at = id && ids.has(id) ? `<a href="#${e(id)}">${label}</a>` : label;
    const state = check?.state ?? "unknown";
    return `<tr><td>${index + 1}. ${e(what)}</td><td>${e(condition.join("; ") || "-")}</td><td class="${state}">${STATES[state]}</td><td class="strip">${at}</td><td>${e(check?.evidence)}</td></tr>`;
  });
  return `<div class="event">${title}<div class="wrap"><table><tr><th>計画</th><th>完了条件</th><th>判定(推定)</th><th>ステップ</th><th>根拠</th></tr>${rows.join("")}</table></div></div>`;
}

/** Links to the task's files and images, relative to the page that holds them. */
function taskLinks(taskDir: string) {
  // Relative to the page that holds the link: the task's page in its own folder, or the index above it.
  const href = (path: string, from = taskDir) => e(relative(from, path).split("/").map(encodeURIComponent).join("/"));
  const link = (name: string, label = name, from = taskDir) => {
    const path = join(taskDir, name);
    return existsSync(path)
      ? `<a href="${href(path, from)}">${e(label)}</a>`
      : `<span class="mute">${e(label)}(なし)</span>`;
  };
  // Only the file's name is taken from the log, so a link never leaves the task's screenshot folder.
  const image = (file: unknown) => {
    const path = join(taskDir, "webhand-screenshots", basename(String(file)));
    return existsSync(path)
      ? `<a href="${href(path)}"><img loading="lazy" src="${href(path)}" alt="screenshot"></a>`
      : "";
  };
  return { href, link, image };
}

type Links = ReturnType<typeof taskLinks>;

/** Each step's number within its attempt, by its stepKey. */
function localStepNumbers(steps: Event[]): Map<string, number> {
  const localSteps = new Map<string, number>();
  const stepCounts = new Map<number, number>();
  for (const step of steps) {
    const local = (stepCounts.get(step.attempt) ?? 0) + 1;
    stepCounts.set(step.attempt, local);
    localSteps.set(stepKey(step.attempt, step.step), local);
  }
  return localSteps;
}

interface Slide {
  id: string;
  label: string;
  mark: string;
  title: string;
  attempt: number;
  html: string[];
}

const startId = (attempt: number) => `s${attempt}-0`;

/** The ids the slides will have. Slide ids include attempts because their displayed step numbers start over each time. */
function slideIds(events: Event[], localSteps: Map<string, number>, withStart: Set<unknown>): Set<string> {
  const steps = events.filter((x) => x.type === "step");
  const ids = new Set<string>(steps.map((x) => `s${x.attempt}-${localSteps.get(stepKey(x.attempt, x.step))}`));
  for (const x of events) {
    if (x.type === "screenshot" && x.after !== "action") ids.add(startId(x.attempt));
    if (x.type === "plan" && !withStart.has(x.attempt)) ids.add(startId(x.attempt));
  }
  return ids;
}

/** The slides of a run, what comes before the first one, and each attempt's plan. */
function taskSlides(events: Event[], note: Note | undefined, localSteps: Map<string, number>, image: Links["image"]) {
  const steps = events.filter((x) => x.type === "step");
  const changed = new Map(events.filter((x) => x.type === "step_result").map((x) => [x.step, x.page_changed]));
  const shots = new Map(events.filter((x) => x.type === "screenshot").map((x) => [`${x.step}/${x.attempt}`, x.file]));
  const withStart = new Set(
    events.filter((x) => x.type === "screenshot" && x.after !== "action").map((x) => x.attempt),
  );
  const firstBad = steps.find((x) => note?.ok_until !== undefined && x.step > note.ok_until)?.step;
  const checks = note?.plan ?? [];
  const checked = (id: string) =>
    checks
      .filter((check) => slideId(check, localSteps) === id)
      .map((check) => `<span class="${check.state}">計画 ${e(check.item)} ${STATES[check.state]}</span>`)
      .join(" ");
  const ids = slideIds(events, localSteps, withStart);
  // What comes before the first screen (the first plan) stays above the slider.
  const intro: string[] = [];
  const slides: Slide[] = [];
  const plans = new Map<number, string>();
  const add = (html: string) => (slides.at(-1)?.html ?? intro).push(html);
  let latestScreenshot: Event | null = null;

  /** An attempt without a first screen starts on the last attempt's final one. */
  const planStart = (x: Event): Slide => {
    const title = `画面(試行 ${e(x.attempt)} 開始)`;
    const previous =
      latestScreenshot && image(latestScreenshot.file)
        ? `<div class="event"><b>${e(title)}</b><p class="mute">前の試行の最終画面を再利用</p>${image(latestScreenshot.file)}</div>`
        : `<div class="event"><b>${e(title)}</b></div>`;
    return { id: startId(x.attempt), label: "0", mark: "", title, attempt: x.attempt, html: [previous] };
  };
  const screenSlide = (x: Event): Slide => {
    const start = x.after === "start";
    const title = `画面(${start ? "開始" : "再開始"}、試行 ${x.attempt})`;
    const id = startId(x.attempt);
    const html = `<div class="event"><b>${e(title)}</b> ${checked(id)}${image(x.file)}</div>`;
    return { id, label: "0", mark: "", title, attempt: x.attempt, html: [html] };
  };
  const stepSlide = (x: Event): Slide => {
    const m = mark(x.step, note, firstBad);
    const result = changed.get(x.step);
    const change = result === true ? " / ページ変化あり" : result === false ? " / ページ変化なし" : "";
    const shot = shots.get(`${x.step}/${x.attempt}`);
    const local = localSteps.get(stepKey(x.attempt, x.step)) ?? x.step;
    const id = `s${x.attempt}-${local}`;
    const html = `<div class="step ${m}"><p><b>ステップ ${e(local)}</b> (試行 ${e(x.attempt)}) ${e(MARK_LABEL[m])} ${e(x.operation)} ${e(firstLine(x.action))} ${checked(id)}<br><span class="mute">選択: ${e(x.decided_by)} / 確信度 ${e(x.confidence)}${change}</span></p>${shot ? image(shot) : ""}</div>`;
    const title = firstLine(x.action);
    return { id, label: String(local), mark: m, title, attempt: x.attempt, html: [html] };
  };

  for (const x of events) {
    if (x.type === "plan") {
      plans.set(x.attempt, planHtml(x, checks, ids, localSteps));
      if (!withStart.has(x.attempt)) slides.push(planStart(x));
      continue;
    }
    if (x.type === "screenshot") latestScreenshot = x;
    if (x.type === "screenshot" && x.after !== "action") {
      slides.push(screenSlide(x));
    } else if (x.type === "step") {
      slides.push(stepSlide(x));
    } else {
      const text = eventText(x);
      if (text !== null) add(`<div class="event mute">${e(text)}</div>`);
    }
  }
  return { intro, slides, plans };
}

/** The numbers and plans that stay on screen, and the slider under them. */
function flowHtml(slides: Slide[], attemptPlans: Map<number, string>): string {
  const groupedSlides = new Map<number, Slide[]>();
  for (const slide of slides) {
    const group = groupedSlides.get(slide.attempt) ?? [];
    group.push(slide);
    groupedSlides.set(slide.attempt, group);
  }
  const strips = [...groupedSlides]
    .map(
      ([attempt, group]) =>
        `<div class="attempt-strip"><b class="attempt-label">試行 ${e(attempt)}</b><p class="strip">${group
          .map((x) => `<a class="${x.mark}" href="#${x.id}" title="${e(x.title)}">${e(x.label)}</a>`)
          .join("")}</p></div>`,
    )
    .join("");
  const plans = [...attemptPlans]
    .map(([attempt, html]) => `<div class="attempt-plan" data-plan-attempt="${e(attempt)}">${html}</div>`)
    .join("");
  const nav = `<div class="nav"><div class="attempt-plans">${plans}</div><div class="attempt-strips">${strips}</div><button type="button" data-move="-1">← 前</button><button type="button" data-move="1">次 →</button><span class="mute">←→ キーや横スクロールでも移動できます</span></div>`;
  const sections = slides.map(
    (x) => `<section class="slide" id="${x.id}" data-attempt="${e(x.attempt)}">${x.html.join("")}</section>`,
  );
  return slides.length ? `${nav}<div class="slider">${sections.join("")}</div>${SLIDER_SCRIPT}` : "";
}

/** The note's verdict on the page, and how far the run went as planned for the index. */
function verdictHtml(note: Note | undefined, events: Event[], localSteps: Map<string, number>) {
  if (!note) return { verdict: `<p class="mute">判定なし</p>`, rangeText: "-" };
  const okUntil =
    note.ok_until === undefined ? null : events.find((x) => x.type === "step" && x.step === note.ok_until);
  const range =
    note.ok_until === undefined
      ? "ずれたステップの指定なし"
      : okUntil
        ? `試行 ${e(okUntil.attempt)} のステップ ${e(localSteps.get(stepKey(okUntil.attempt, okUntil.step)) ?? okUntil.step)} まで`
        : `実行ログのステップ ${e(note.ok_until)} まで`;
  const verdict = `<p><b>${e(note.summary)}</b></p><p>${e(note.detail)}</p><p>想定どおりに進んだ範囲: <b>${range}</b></p>`;
  return { verdict, rangeText: note.ok_until === undefined ? "-" : range };
}

function taskPage(
  row: Row,
  taskDir: string,
  reportDir: string,
  events: Event[],
  note: Note | undefined,
  config: WebArenaConfig,
) {
  const { href, link, image } = taskLinks(taskDir);
  const localSteps = localStepNumbers(events.filter((x) => x.type === "step"));
  const { intro, slides, plans } = taskSlides(events, note, localSteps, image);
  const flow = flowHtml(slides, plans);
  const goal = events.find((x) => x.type === "run_start")?.goal ?? "";
  const response = join(taskDir, config.agent_response_file_name);
  const { verdict, rangeText } = verdictHtml(note, events, localSteps);
  const files = [
    link(config.eval_result_file_name),
    link("webhand.jsonl"),
    link(config.agent_response_file_name),
    link(config.trace_file_name),
    link("webhand-screenshots", "スクリーンショット一覧"),
  ].join(" | ");
  const hostPlans = events.filter((x) => x.type === "host_plan");
  const body = `<p><a href="${href(join(reportDir, "index.html"))}">← 一覧</a></p><h1>タスク ${row.task_id}</h1><div class="box"><b>タスク内容</b><p>${e(goal)}</p></div><div class="box"><p>採点: <b>${e(scoreText(row))}</b> / 実行側の申告: ${e(row.status)} / 試行 ${e(row.attempts)}</p>${verdict}</div><p>${files}</p>${existsSync(response) ? `<p class="mute">提出した回答: <code>${e(readFileSync(response, "utf8"))}</code></p>` : ""}${NOTICE}${hostPlanHtml(hostPlans)}<h2>実行の流れ</h2>${intro.join("")}${flow}`;
  const shown = existsSync(join(taskDir, config.eval_result_file_name));
  const evalLink = shown ? link(config.eval_result_file_name, config.eval_result_file_name, reportDir) : "-";
  const rangeText =
    note?.ok_until === undefined ? "-" : okUntil ? range : `実行ログのステップ ${e(note.ok_until)} まで`;
  const indexRow = `<tr><td><a href="${row.task_id}/${row.task_id}.html">${row.task_id}</a></td><td>${e(goal)}</td><td>${e(scoreText(row))}</td><td>${e(row.status)}</td><td>${hostPlanCell(hostPlans)}</td><td>${note ? e(note.summary) : '<span class="mute">判定なし</span>'}</td><td>${rangeText}</td><td>${evalLink}</td></tr>`;
  return { html: page(`タスク ${row.task_id}`, body, "task"), indexRow };
}

/** Writes DIR/index.html and DIR/ID/ID.html, and returns the index's path. Failed and unscored tasks are listed first. */
export function writeHtmlReport(outputDir: string, config: WebArenaConfig, notesFile?: string | null): string {
  const report = summarizeRunDir(outputDir, config);
  const reportDir = report.output_dir;
  const notes = readNotes(notesFile ? resolve(notesFile) : join(reportDir, "notes.json"));
  const write = (name: string, text: string) => writeFileSync(join(reportDir, name), text, { mode: 0o600 });
  const rows = [...report.tasks].sort((a, b) => Number(failed(b)) - Number(failed(a)) || a.task_id - b.task_id);
  const index = rows.map((row) => {
    const taskDir = join(report.output_dir, String(row.task_id));
    const events = row.log_path ? (readJsonLines(readFileSync(row.log_path, "utf8")) as Event[]) : [];
    const made = taskPage(row, taskDir, reportDir, events, notes[row.task_id], config);
    write(join(String(row.task_id), `${row.task_id}.html`), made.html);
    return made.indexRow;
  });
  const summary = `全 ${report.total} 件: 成功 ${report.success} / 失敗 ${report.failure} / 採点エラー ${report.error} / 未採点 ${report.unevaluated}(webarena_verified_score。tasks/ の verify() とは別の指標)`;
  write(
    "index.html",
    page(
      "WebArena レポート",
      `<h1>WebArena レポート</h1><p><code>${e(report.output_dir)}</code></p><p>${e(summary)}</p>${NOTICE}<div class="wrap"><table><tr><th>ID</th><th>タスク内容</th><th>採点</th><th>申告</th><th>全体計画</th><th>判定(推定)</th><th>想定どおりの範囲</th><th>eval_result.json</th></tr>${index.join("")}</table></div>`,
    ),
  );
  return join(reportDir, "index.html");
}
