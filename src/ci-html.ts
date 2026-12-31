import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import type { CiResult } from "./ci.js";
import { formatBackend } from "./check/check.js";

/** Escape text for HTML and for attribute values. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

/** A file on disk as an inline data URL, or undefined when it cannot be read. */
export function imageDataUrl(file: string | undefined): string | undefined {
  if (!file || !existsSync(file)) return undefined;
  try {
    const mime = MIME[extname(file).toLowerCase()] ?? "image/png";
    return `data:${mime};base64,${readFileSync(file).toString("base64")}`;
  } catch {
    return undefined;
  }
}

function img(file: string | undefined, alt: string): string {
  const src = imageDataUrl(file);
  return src ? `<p><img alt="${escapeHtml(alt)}" src="${src}"></p>` : "";
}

const ICON = { error: "✖", warn: "▲", info: "·" } as const;

/**
 * One self-contained HTML file for the `ci` receipt: score, findings, check, scenarios and the screenshots
 * as data URLs. No outside requests, and all project text is escaped (#269).
 */
export function formatCiHtml(r: CiResult): string {
  const rev = r.review;
  const title = `Threesmith receipt: ${r.ok ? "pass" : "fail"}`;
  const parts: string[] = [];
  parts.push("<!doctype html>", '<html lang="en">', "<head>", '<meta charset="utf-8">', '<meta name="viewport" content="width=device-width, initial-scale=1">', `<title>${escapeHtml(title)}</title>`, "<style>", CSS, "</style>", "</head>", "<body>");
  parts.push(`<h1>${r.ok ? "✅" : "❌"} ${escapeHtml(title)}</h1>`);
  if (r.reasons.length) parts.push(`<ul class="reasons">${r.reasons.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`);

  parts.push("<section>", "<h2>Review</h2>");
  if (rev.score === null) parts.push(`<p>No three.js code found (${rev.filesScanned} files scanned).</p>`);
  else {
    const v = rev.three ? `three r${rev.three.release}` : "newest API (three not installed)";
    parts.push(`<p class="score">${escapeHtml(String(rev.score))}/100 (${escapeHtml(String(rev.grade))})</p>`);
    parts.push(`<p>Checked against ${escapeHtml(v)}. ${rev.threeFiles} three.js files · ${rev.counts.error} errors · ${rev.counts.warn} warnings · ${rev.counts.info} notes.</p>`);
    if (rev.categories.length) {
      parts.push(`<table><thead><tr><th>Category</th><th>Score</th></tr></thead><tbody>${rev.categories.map((c) => `<tr><td>${escapeHtml(c.category)}</td><td>${escapeHtml(String(c.score))}</td></tr>`).join("")}</tbody></table>`);
    }
    if (rev.findings.length) {
      parts.push("<h3>Findings</h3>", '<ul class="findings">');
      for (const f of rev.findings) {
        parts.push(`<li class="${escapeHtml(f.severity)}"><span class="rule">${ICON[f.severity]} ${escapeHtml(f.rule)}</span> <code>${escapeHtml(f.file)}:${escapeHtml(String(f.line))}</code><p>${escapeHtml(f.message)}</p><p class="fix">Fix: ${escapeHtml(f.fix)}</p>${f.snippet ? `<pre><code>${escapeHtml(f.snippet)}</code></pre>` : ""}</li>`);
      }
      parts.push("</ul>");
    }
  }
  parts.push("</section>");

  if (r.check) {
    const c = r.check;
    parts.push("<section>", "<h2>Headless check</h2>");
    parts.push(`<p>${c.ok ? "Passed" : "Failed"}: ${c.stats.canvases} canvas, contexts ${escapeHtml(c.stats.contexts.join(", ") || "none")} (backend ${escapeHtml(formatBackend(c.stats.backend))}), ${c.stats.frames} frames, three ${c.stats.threeRevision ? "r" + escapeHtml(c.stats.threeRevision) : "?"}.</p>`);
    if (c.issues.length) parts.push(`<ul class="findings">${c.issues.map((i) => `<li class="${escapeHtml(i.severity)}">${i.severity === "error" ? "✖" : "▲"} <code>${escapeHtml(i.kind)}</code> ${escapeHtml(i.message)}</li>`).join("")}</ul>`);
    if (c.baseline) parts.push(`<p>Baseline <code>${escapeHtml(c.baseline.name)}</code>: ${escapeHtml(c.baseline.status)}${c.baseline.ratio !== undefined ? ` (${(c.baseline.ratio * 100).toFixed(2)}% changed)` : ""}</p>${img(c.baseline.diffImage, "baseline diff")}`);
    parts.push(img(c.screenshot, "page screenshot"));
    parts.push("</section>");
  }

  if (r.scenarios?.length) {
    const passed = r.scenarios.filter((s) => s.ok).length;
    parts.push("<section>", `<h2>Scenarios: ${passed} of ${r.scenarios.length} passed</h2>`, '<ul class="scenarios">');
    for (const s of r.scenarios) {
      parts.push(`<li>${s.ok ? "✔" : "✖"} <code>${escapeHtml(s.name)}</code> (${s.seconds.toFixed(1)} s)`);
      const failedClaims = s.claims.filter((x) => !x.ok);
      if (failedClaims.length) parts.push(`<ul>${failedClaims.map((cl) => `<li>${escapeHtml(cl.text)}: ${escapeHtml(cl.message)}</li>`).join("")}</ul>`);
      if (s.screenshot) parts.push(img(s.screenshot, `scenario ${s.name}`));
      parts.push("</li>");
    }
    parts.push("</ul>", "</section>");
  }

  if (r.perf) {
    const pf = r.perf;
    parts.push("<section>", "<h2>Budget</h2>");
    parts.push(`<p>Frame p95 ${pf.frame.p95} ms, ${pf.calls.max} draw calls, ${pf.triangles.max} triangles, ${pf.programs} programs, ${pf.textures} textures (${pf.frames} frames).</p>`);
    const rows = [...pf.budgets, ...(pf.loadBudgets ?? [])];
    if (rows.length) parts.push(`<ul>${rows.map((b) => `<li>${b.ok ? "✔" : "✖"} <code>${escapeHtml(b.metric)}</code> ${escapeHtml(String(b.actual ?? "not reached"))} (limit ${escapeHtml(String(b.limit))})</li>`).join("")}</ul>`);
    parts.push("</section>");
  }

  if (r.compare) {
    const cmp = r.compare;
    parts.push("<section>", "<h2>Three release compare</h2>");
    parts.push(`<p>r${escapeHtml(String(cmp.base.release))} → r${escapeHtml(String(cmp.target.release))}: ${escapeHtml(cmp.verdict)}.</p>`);
    if (cmp.changes.length) parts.push(`<ul>${cmp.changes.map((ch) => `<li>${ch.unexplained ? "▲" : "✔"} ${escapeHtml(ch.message)}</li>`).join("")}</ul>`);
    if (cmp.problems.length) parts.push(`<ul>${cmp.problems.map((p) => `<li>✖ ${escapeHtml(p)}</li>`).join("")}</ul>`);
    parts.push("</section>");
  }

  parts.push(`<footer>Made by <a href="https://github.com/laaielichter/Threesmith">Threesmith</a></footer>`, "</body>", "</html>");
  return parts.filter((p) => p !== "").join("\n") + "\n";
}

const CSS = `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; line-height: 1.45; }
body { margin: 0 auto; max-width: 52rem; padding: 1.25rem; background: Canvas; color: CanvasText; }
h1 { font-size: 1.5rem; }
h2 { font-size: 1.15rem; margin-top: 1.6rem; }
table { border-collapse: collapse; }
th, td { border: 1px solid GrayText; padding: 0.25rem 0.6rem; text-align: left; }
.score { font-size: 1.4rem; font-weight: 600; }
code, pre { font-family: ui-monospace, monospace; }
pre { overflow-x: auto; padding: 0.5rem; background: color-mix(in srgb, CanvasText 8%, Canvas); }
img { max-width: 100%; height: auto; border: 1px solid GrayText; }
.findings li { margin-bottom: 0.5rem; }
.error .rule { color: #d33; }
.warn .rule { color: #b26a00; }
.reasons { padding-left: 1.2rem; }
footer { margin-top: 2rem; font-size: 0.85rem; opacity: 0.75; }
@media (prefers-color-scheme: dark) { .error .rule { color: #ff7b72; } .warn .rule { color: #e3b341; } }
`;
