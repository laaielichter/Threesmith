import { callArgs, closeOf, esc, splitTop, stringEnd } from "./parse.js";
import type { SourceFile } from "./source.js";
import type { Report, Rule } from "./types.js";

/** Core module specifiers and direct CDN builds, excluding addon and unrelated packages. */
function isThreeModule(spec: string): boolean {
  return spec === "three" || spec === "three/webgpu"
    || /^https?:\/\/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com|esm\.sh|cdn\.skypack\.dev)\/three(?:@[\w.-]+)?(?:\/build\/three\.(?:module|webgpu)(?:\.min)?\.js|\/webgpu)?(?:[?#].*)?$/.test(spec)
    || /^https?:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/three\.js\/[\w.-]+\/three\.module(?:\.min)?\.js$/.test(spec);
}

const id = String.raw`[A-Za-z_$][\w$]*`;
const qualified = id + String.raw`(?:\s*\.\s*` + id + ")?";
const dot = String.raw`\s*\.\s*`;
const constructed = "new\\s+" + qualified;
const receiver = `(?:\\(\\s*${constructed}(?:\\s*\\([^()]*\\))?\\s*\\)|${constructed}\\s*\\([^()]*\\)|${id}(?:${dot}${id}){0,2})`;

const digits = String.raw`\d(?:_?\d)*`;
const integer = String.raw`(?:0|[1-9](?:_?\d)*)`;
const number = String.raw`([+-]?\s*(?:0[xX][\da-fA-F](?:_?[\da-fA-F])*|0[bB][01](?:_?[01])*|0[oO][0-7](?:_?[0-7])*|(?:`
  + integer + `(?:\\.(?:${digits})?)?|\\.${digits})(?:[eE][+-]?${digits})?))`;
const triple = `\\(\\s*${number}\\s*,\\s*${number}\\s*,\\s*${number}\\s*,?\\s*\\)`;
const calls = new RegExp(`(?<![\\w$.#])((${receiver})${dot}setRGB|new\\s+(${qualified}))\\s*${triple}`, "g");
const candidate = new RegExp(calls.source);
const parameter = new RegExp(`^(${id})(?:\\s*:\\s*(${qualified}))?$`);
const annotation = new RegExp(`^\\s*:\\s*(${qualified})\\s*(?=[=;]|$)`);
const initializer = new RegExp(`^\\s*=\\s*new\\s+(${qualified})\\s*(?=\\()`);

type Range = { start: number; end: number };
type Binding = { name: string; kind: "import" | "type" | "instance" | "declared" | "unknown"; target: string; at: number; scope: Range };

function maskJsxText(code: string): string {
  const closing = new Set([...code.matchAll(/<\/([\w$.:-]*)\s*>/g)].map((m) => m[1]));
  if (!closing.size) return code;
  const chars = code.split("");
  const tags = /['"`]|<(\/?)([\w$.:-]*)(?=[\s/>])/g;
  // Keep ordinary expression containers in attributes and children. Skip a container
  // as a whole if it embeds more JSX.
  function afterExpression(open: number): number {
    const end = closeOf(code, open);
    if (end < 0) {
      chars.fill(" ", open);
      return code.length;
    }
    if (/<(?:[A-Za-z][\w$.:-]*[\s/>]|>)/.test(code.slice(open + 1, end))) chars.fill(" ", open + 1, end);
    return end + 1;
  }
  let depth = 0;
  for (let tag; (tag = tags.exec(code));) {
    if (tag[0][0] !== "<") {
      tags.lastIndex = stringEnd(code, tag.index) + 1;
      continue;
    }
    if (!depth && !closing.has(tag[2])) continue;
    let pos = tags.lastIndex;
    while (pos < code.length && code[pos] !== ">") {
      if (code[pos] === "{") pos = afterExpression(pos);
      else if (/['"]/.test(code[pos]!)) pos = stringEnd(code, pos) + 1;
      else pos++;
    }
    tags.lastIndex = pos + 1;
    if (tag[1]) {
      chars[tag.index + 1] = " ";
      depth = Math.max(0, depth - 1);
    } else if (code[pos - 1] === "/") chars[pos - 1] = " ";
    else depth++;
    if (!depth) continue;
    pos++;
    while (pos < code.length && code[pos] !== "<") {
      if (code[pos] === "{") pos = afterExpression(pos);
      else {
        if (code[pos] !== "\n") chars[pos] = " ";
        pos++;
      }
    }
    tags.lastIndex = pos;
  }
  return chars.join("");
}

// Resolve direct imports, const initializers and simple annotations only within this script.
// Block, parameter and generic declarations mask outer names. Factory results, re-exports
// and data flow across assignments or modules require more evidence than this rule collects.
function bindings(text: string, code: string) {
  const root = { start: 0, end: code.length };
  const blocks: Range[] = [];
  const pairs = new Map<number, number>();
  const stack: number[] = [];
  for (const m of code.matchAll(/[()[\]{}]/g)) {
    if ("([{".includes(m[0])) stack.push(m.index);
    else {
      const open = stack.pop();
      if (open === undefined || "([{".indexOf(code[open]!) !== ")]}".indexOf(m[0])) return;
      pairs.set(m.index, open);
      pairs.set(open, m.index);
      if (m[0] === "}") blocks.push({ start: open + 1, end: m.index });
    }
  }
  if (stack.length) return;
  const scopeAt = (at: number) => blocks.find((b) => b.start <= at && at < b.end) ?? root;
  const names: Binding[] = [];
  const functions: Range[] = [];
  const lookup = (name: string, at: number) => names.filter((b) => b.name === name && b.scope.start <= at && at < b.scope.end)
    .sort((a, b) => (a.scope.end - a.scope.start) - (b.scope.end - b.scope.start)).at(0);
  const add = (name: string, kind: Binding["kind"], target: string, at: number, scope = scopeAt(at)) => names.push({ name, kind, target, at, scope });

  function generics(list: string, scope: Range) {
    for (const part of splitTop(list)) {
      const name = part.text.trim().match(/^(?:const\s+)?([\w$]+)/)?.[1];
      if (name) add(name, "unknown", "", scope.start, scope);
    }
  }
  for (const m of code.matchAll(/\bclass\s+[\w$]+\s*<([^{};]*)>[^{};]*\{/g)) {
    const open = m.index + m[0].length - 1;
    generics(m[1]!, { start: open, end: pairs.get(open)! });
  }
  // Parameters and generic type parameters belong to the body, including concise arrow functions.
  for (const m of code.matchAll(/(\)|[A-Za-z_$][\w$]*)\s*(?::\s*[\w$.[\]<>]+\s*)?(=>\s*|(?=\{))/g)) {
    const parens = m[1] === ")";
    if (!parens && !m[2]) continue;
    const open = parens ? pairs.get(m.index)! : m.index;
    const prefix = code.slice(0, open).trimEnd();
    if (parens && /\b(?:if|while|for|switch|with)$/.test(prefix)) continue;
    const start = m.index + m[0].length;
    let end = pairs.get(start);
    if (code[start] !== "{") {
      end = start;
      while (end < code.length && !/[,;)}\]]/.test(code[end]!)) end = (pairs.get(end) ?? end) + 1;
    }
    const body = { start, end: end ?? code.length };
    if (!/\bcatch$/.test(prefix)) functions.push(body);
    generics(/<([^{};()]*)>$/.exec(prefix)?.[1] ?? "", body);
    for (const part of splitTop(parens ? code.slice(open + 1, m.index) : m[1]!)) {
      const p = parameter.exec(part.text.trim());
      if (p && !/\bcatch$/.test(prefix)) add(p[1]!, "declared", p[2] ?? "", start, body);
      else for (const token of part.text.matchAll(/[A-Za-z_$][\w$]*/g)) add(token[0], "unknown", "", start, body);
    }
  }

  let usesThree = false;
  function imports(clause: string, spec: string, typeOnly: boolean, at: number, cjs: boolean) {
    const three = cjs ? spec === "three" || spec === "three/webgpu" : isThreeModule(spec);
    for (const entry of splitTop(clause)) {
      const part = entry.text.trim();
      const named = part.startsWith("{");
      for (const item of named ? splitTop(part.slice(1, -1)) : [entry]) {
        const bits = item.text.trim().replace(/^type\s+/, "").split(cjs ? /\s*:\s*/ : /\s+as\s+/);
        const type = typeOnly || /^type\s/.test(item.text.trim());
        if (three && !type) usesThree = true;
        const target = named || bits[0] === "*" ? bits[0]! : cjs ? "*" : "";
        add(bits.at(-1)!, type ? "type" : "import", three ? target : "", at);
      }
    }
  }
  // Read module specifiers from the original string only after locating the import in masked code.
  for (const m of code.matchAll(/\bimport\s*(type\s+)?((?:[\w$]+\s*,\s*)?(?:\{[^{}]*\}|\*\s+as\s+[\w$]+)|[\w$]+)\s*from\s*(["'])/g)) {
    const quote = m.index + m[0].length - 1;
    imports(m[2]!, text.slice(quote + 1, stringEnd(text, quote)), !!m[1], m.index, false);
  }
  const decl = /\b(const|let|var|class|function|interface|type|enum)\s+([A-Za-z_$][\w$]*|\{[^{}]*\}|\[[^[\]]*\])/g;
  for (const m of code.matchAll(decl)) {
    const at = m.index + m[0].length;
    const rest = code.slice(at);
    const name = m[2]!;
    // A named class expression binds its name inside the class body.
    if (m[1] === "class" && /(?:[=(,:!?\[]|\b(?:return|yield))\s*$/.test(code.slice(0, m.index))) {
      const body = /^\s*(?:extends\s+[\w$.]+\s*)?\{/.exec(rest);
      if (body) {
        const open = at + body[0].length - 1;
        add(name, "unknown", "", m.index, { start: open, end: pairs.get(open)! });
        continue;
      }
    }
    // A lexical iteration variable belongs to the loop, including its header.
    if (m[1] !== "var" && /^\s+(?:of|in)\b/.test(rest)) {
      if (/\bfor(?:\s+await)?\s*\(\s*$/.test(code.slice(0, m.index))) {
        const open = code.lastIndexOf("(", m.index);
        const body = pairs.get(open)! + 1;
        let end = body + code.slice(body).match(/^\s*/)![0].length;
        if (code[end] === "{") end = pairs.get(end)! + 1;
        else while (end < code.length && !/[;)}\]\n]/.test(code[end]!)) end = (pairs.get(end) ?? end) + 1;
        for (const token of name.matchAll(/[A-Za-z_$][\w$]*/g)) add(token[0], "unknown", "", m.index, { start: open, end });
        continue;
      }
    }
    const type = /^(?:const|let)$/.test(m[1]!) && annotation.exec(rest);
    if (type && /^[\w$]/.test(name)) {
      add(name, "declared", type[1]!, m.index);
      continue;
    }
    const req = /^\s*=\s*require\s*\(\s*(["'])/.exec(rest);
    if (m[1] === "const" && req && !lookup("require", m.index) && !/\b(?:const|let|var|function)\s+require\b/.test(code)) {
      const quote = at + req[0].length - 1;
      const end = stringEnd(text, quote);
      if (/^\s*\)[^\S\r\n]*(?:;|$|\r?\n(?!\s*[.?(]))/.test(code.slice(end + 1))) {
        imports(name, text.slice(quote + 1, end), false, m.index, true);
        continue;
      }
    }
    const init = m[1] === "const" && initializer.exec(rest);
    const args = init && callArgs(code, at + init[0].length);
    if (init && args && /^[^\S\r\n]*(?:;|$|\r?\n(?!\s*[.?(]))/.test(code.slice(args.end + 1)) && /^[\w$]/.test(name)) {
      add(name, "instance", init[1]!, m.index);
    } else {
      const scope = m[1] === "var" ? functions.findLast((f) => f.start <= m.index && m.index < f.end) ?? root : scopeAt(m.index);
      for (const token of name.matchAll(/[A-Za-z_$][\w$]*/g)) add(token[0], "unknown", "", m.index, scope);
    }
  }
  for (const m of code.matchAll(/,\s*([A-Za-z_$][\w$]*)\s*=(?!=|>)/g)) add(m[1]!, "unknown", "", m.index);
  // A write makes a conventional receiver or global namespace ambiguous.
  function written(name: string, binding?: Binding): boolean {
    const re = new RegExp(`(?<![\\w$.])${esc(name)}\\s*(?:[|&?]{2})?=(?!=|>)`, "g");
    return [...code.matchAll(re)].some((m) => lookup(name, m.index) === binding);
  }
  function symbol(ref: string, at: number, type = false): string {
    const [name, member] = ref.split(/\s*\.\s*/);
    const b = lookup(name!, at);
    if (!b) return name === "THREE" && !written(name) ? member ?? "" : "";
    if (b.kind !== "import" && !(type && b.kind === "type")) return "";
    return member ? (b.target === "*" ? member : "") : b.target;
  }
  usesThree ||= [...code.matchAll(/(?<![\w$.])THREE\s*\.\s*[A-Z]/g)].some((m) => symbol("THREE.Color", m.index) === "Color");
  return { lookup, symbol, written, usesThree };
}

type Names = NonNullable<ReturnType<typeof bindings>>;
function colorReceiver(receiver: string, at: number, names: Names): boolean {
  const ctor = new RegExp(`^\\(?\\s*new\\s+(${qualified})`).exec(receiver);
  if (ctor) return names.symbol(ctor[1]!, at) === "Color";
  const [name, ...path] = receiver.split(/\s*\.\s*/);
  const b = names.lookup(name!, at);
  if ((!b || b.kind === "declared") && names.written(name!, b)) return false;
  if (b?.kind === "instance" && b.at > at) return false;
  const conventional = !b || (b.kind === "declared" && !b.target);
  const cls = b && (b.kind === "instance" || b.kind === "declared") ? names.symbol(b.target, b.at, b.kind === "declared") : "";
  if (!path.length) return cls === "Color" || (names.usesThree && conventional && name === "color");
  if (path.join(".") === "material.color") return (names.usesThree && conventional) || /^(?:Mesh|SkinnedMesh|InstancedMesh|Line|LineSegments|LineLoop|Points|Sprite)$/.test(cls);
  return path.join(".") === "color" && /^(?:Mesh(?:Basic|Standard|Physical|Lambert|Phong|Toon|Matcap)|Line(?:Basic|Dashed)|Points|Sprite|Shadow)Material$/.test(cls);
}

function scriptCode(file: SourceFile, text: string): string {
  const script = /\.[jt]sx$/.test(file.path) ? maskJsxText(text) : text;
  const chars = script.split("");
  // Match a regexp at an expression start before interpreting quotes inside its body.
  const tokens = /['"`]|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|(?![\s\S]))|(?:^|=>|[=(:,;!?[{]|\b(?:return|throw|case))\s*(\/(?![/*])(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/\\[\r\n])+\/[a-z]*)/gm;
  for (let m; (m = tokens.exec(script));) {
    let start = m.index;
    let end = tokens.lastIndex;
    if (m[1]) start = end - m[1].length; // preserve the token that introduced the regexp
    else if (m[0].length === 1) {
      start++; // preserve string delimiters for import recognition
      end = stringEnd(script, m.index);
      tokens.lastIndex = end + 1;
    }
    for (let i = start; i < end; i++) if (chars[i] !== "\n") chars[i] = " ";
  }
  return chars.join("");
}

function checkScript(file: SourceFile, text: string, offset: number, report: Report): void {
  const code = scriptCode(file, text);
  let names: Names | undefined;
  for (const m of code.matchAll(calls)) {
    const rgb = m.slice(4).map((s) => (s.startsWith("-") ? -1 : 1) * Number(s.replace(/^[+-]/, "").replace(/[\s_]/g, "")));
    if (!rgb.every(Number.isFinite) || !rgb.some((n) => n > 1)) continue;
    if (code.slice(0, m.index).trimEnd().endsWith(".")) continue;
    // A JS regex literal fits on one line. When slashes enclose the candidate on that line,
    // leave it alone (this can also exclude an expression surrounded by division operators).
    const lineEnd = code.indexOf("\n", m.index);
    if (code.lastIndexOf("/", m.index) > code.lastIndexOf("\n", m.index)
      && code.slice(m.index + m[0].length, lineEnd < 0 ? code.length : lineEnd).includes("/")) continue;
    names ??= bindings(text, code);
    if (!names) return;
    if (m[3] ? names.symbol(m[3], m.index) !== "Color" : !colorReceiver(m[2]!, m.index, names)) continue;
    let fix = "Check the intended color space and range. Keep the values if HDR is intended.";
    if (rgb.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      const callee = text.slice(m.index, m.index + m[1]!.length);
      // Keep receiver grouping intact. For multiline receivers give advice without rewriting the expression.
      if (/[\r\n]/.test(callee)) fix = "For working-space bytes divide each component by 255. For CSS sRGB bytes use an rgb() string with the Color constructor or setStyle().";
      else {
        const normalized = rgb.map((n) => n === 0 ? "0" : `${n} / 255`).join(", ");
        const cssCall = m[3] ? callee : callee.replace(/setRGB$/, "setStyle");
        fix = `For working-space bytes use ${callee}( ${normalized} ). For CSS sRGB bytes use ${cssCall}( 'rgb(${rgb.join(", ")})' ).`;
      }
    }
    report(file, offset + m.index, { fix });
  }
}

function* scripts(file: SourceFile) {
  if (!/\.(?:html?|vue|svelte)$/.test(file.path)) {
    yield { text: file.raw, offset: 0 };
    return;
  }
  // Consume whole opening tags so script-like text in an attribute stays in markup.
  const tags = /<!--[\s\S]*?(?:-->|$)|<([a-z][\w:.-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^<>"'])*)>/gi;
  for (let tag; (tag = tags.exec(file.raw));) {
    const name = tag[1]?.toLowerCase();
    if (!name || !["script", "textarea", "title", "style", "template"].includes(name)) continue;
    const offset = tags.lastIndex;
    const close = new RegExp("</" + name + "\\s*>", "gi");
    close.lastIndex = offset;
    const end = close.exec(file.raw);
    if (!end) return;
    tags.lastIndex = close.lastIndex;
    if (name !== "script") continue;
    const type = /^(?:"[^"]*"|'[^']*'|[^"'])*?\s+type\s*=\s*["']?([^"'\s>]+)/i.exec(tag[2]!)?.[1]?.toLowerCase();
    if (type && !["module", "text/javascript", "application/javascript", "text/typescript"].includes(type)) continue;
    yield { text: file.raw.slice(offset, end.index), offset };
  }
}

export const colorComponents: Rule = {
  id: "color-components-255",
  category: "color",
  severity: "warn",
  title: "RGB components above 1",
  message: "SDR RGB components range from 0 to 1 in the working color space. Values above 1 may be intentional for HDR or emissive colors.",
  fix: "Check whether the components are working-space values or CSS sRGB bytes.",
  check(ctx, report) {
    for (const file of ctx.three) {
      if (!/\b(?:Color|setRGB)\b/.test(file.text) || !candidate.test(file.text)) continue;
      for (const { text, offset } of scripts(file)) checkScript(file, text, offset, report);
    }
  },
};
