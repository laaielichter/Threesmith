import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CiResult } from "../src/ci.js";
import { escapeHtml, formatCiHtml, imageDataUrl } from "../src/ci-html.js";
import { project, THREE_DIR } from "./helpers.js";

// 1x1 transparent PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

function receiptWith(shot: string): CiResult {
  return {
    ok: false,
    reasons: ["score < 90 & bad"],
    review: {
      path: "/p",
      three: null,
      filesScanned: 1,
      threeFiles: 1,
      score: 50,
      grade: "F",
      categories: [{ category: "correctness", score: 50 }],
      findings: [
        {
          rule: "r<script>",
          category: "correctness",
          severity: "error",
          file: "a<b>.js",
          line: 3,
          message: "<script>alert(1)</script>",
          fix: "fix & <b>it</b>",
          snippet: "new THREE.Geometry()",
        },
      ],
      counts: { error: 1, warn: 0, info: 0 },
    },
    check: {
      ok: true,
      url: "x",
      issues: [{ kind: "<script>", severity: "warn", message: "<img src=x onerror=1>" }],
      stats: { canvases: 1, contexts: ["webgl2"], frames: 5, threeRevision: "187", dominantColor: 0, webgpuAdapter: null, backend: "webgl2", adapter: null },
      screenshot: shot,
    },
    scenarios: [
      {
        name: "s<1>",
        file: "x.json",
        ok: false,
        claims: [{ text: "a<b", ok: false, message: "m<script>" }],
        errors: [],
        seconds: 1.2,
        screenshot: shot,
        run: {},
      },
    ],
    markdown: "",
  } as unknown as CiResult;
}

describe("ci --html receipt (#269)", () => {
  it("escapes project text and inlines screenshots as data URLs", () => {
    const dir = mkdtempSync(join(tmpdir(), "threesmith-html-"));
    const shot = join(dir, "last.png");
    writeFileSync(shot, PNG);
    const html = formatCiHtml(receiptWith(shot));

    expect(html).toContain("<!doctype html>");
    expect(html).toContain("50/100 (F)");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("a&lt;b&gt;.js");
    expect(html).toContain("r&lt;script&gt;");
    expect(html).toContain("fix &amp; &lt;b&gt;it&lt;/b&gt;");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
  });

  it("makes one file with no outside requests", () => {
    const html = formatCiHtml(receiptWith(""));
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/\bsrc=["']https?:/i);
    expect(html).not.toMatch(/@import/i);
    // Only the credit link points outside, and it is a link, not a request.
    const withoutCredit = html.replace('<a href="https://github.com/laaielichter/Threesmith">Threesmith</a>', "");
    expect(withoutCredit).not.toMatch(/href=["']https?:/i);
    expect(withoutCredit).not.toMatch(/https?:\/\//);
  });

  it("drops a screenshot file that is missing", () => {
    expect(imageDataUrl(join(tmpdir(), "no-such-threesmith-file.png"))).toBeUndefined();
    expect(formatCiHtml(receiptWith(join(tmpdir(), "no-such-threesmith-file.png")))).not.toContain("data:image/png");
  });

  it("escapes the five HTML characters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
});

describe.skipIf(!existsSync("dist/cli.js"))("ci --html output", () => {
  it("writes the HTML receipt to the file and still prints markdown", () => {
    const dir = project({ "a.js": readFileSync("test/fixtures/modern.js", "utf8") });
    const out = join(mkdtempSync(join(tmpdir(), "threesmith-html-out-")), "report.html");
    const r = spawnSync(process.execPath, ["dist/cli.js", "ci", dir, "--three", THREE_DIR, "--html", out], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Threesmith receipt");
    expect(existsSync(out)).toBe(true);
    const html = readFileSync(out, "utf8");
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("✅ Threesmith receipt: pass");
  }, 30_000);
});
