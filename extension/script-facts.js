/**
 * Turns a page's JavaScript, minified or not, into short facts for the AI: what each button checks and does, what happens when
 * the page loads, the tables the code holds and the messages it can show. The code itself is never part of the result, except
 * for a condition or formula written out with names replaced by what they stand for.
 * shortcut: one file at a time, and only names that are set once are looked through; code that builds its handlers at run time gives nothing.
 */
import { parse } from "./vendor/acorn.mjs";

const MAX = 160; // characters of one condition or value
const cut = (text, max = MAX) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
const isFunction = (n) => /Function/.test(n?.type ?? "");
const each = (node, visit) => {
  for (const key in node) {
    if (key === "parent") continue;
    const child = node[key];
    if (Array.isArray(child)) { for (const c of child) if (c?.type) visit(c); } else if (child?.type) visit(child);
  }
};
const keyOf = (p) => p.computed && p.key?.type !== "Literal" ? undefined : p.key?.name ?? String(p.key?.value);
const propOf = (m) => m?.type === "MemberExpression" ? m.computed ? (m.property.type === "Literal" ? String(m.property.value) : undefined) : m.property.name : undefined;

/** Names whose values are kept from the AI. */
export const INSPECT_SECRET = "csrf|xsrf|token|nonce|secret|passw|credential|signature|api[-_]?key|access[-_]?key|cookies?$|session[-_]?(id|key)|cvv|cvc|card.?num|(^|[-_])(auth|sig|sid|jwt|otp|pin|ssn)$";
const SECRET = new RegExp(INSPECT_SECRET, "i");
/** The value, or "[hidden]" for one word of 6 characters or more under such a name. A sentence, like a password rule, stays. */
const kept = (name, v) => typeof v === "string" && /^\S{6,}$/.test(v) && SECRET.test(name ?? "") ? "[hidden]" : v;
const withoutSecrets = (v, name) => v === null || typeof v !== "object" ? kept(name, v) : Array.isArray(v) ? v.map((x) => withoutSecrets(x, name)) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutSecrets(x, SECRET.test(name ?? "") ? name : k)]));

/** One line per row for a list of records, `key value` pairs for a record. */
export const tableText = (value, name = "", max = 60) => table(withoutSecrets(value, name.split(".").at(-1)), name, max);
function table(value, name, max) {
  const scalar = (v) => v === null || typeof v !== "object";
  const cell = (v) => v === undefined ? "" : scalar(v) ? String(v) : Array.isArray(v) && v.every(scalar) ? v.slice(0, 12).join("/") + (v.length > 12 ? "/…" : "") : cut(table(v, "", 5).replace(/\n/g, "; "), 120);
  const head = name ? `${name}: ` : "";
  if (scalar(value)) return head + String(value);
  if (Array.isArray(value)) {
    if (!value.length) return head + "empty";
    if (value.every(scalar)) return head + value.slice(0, 200).join(", ") + (value.length > 200 ? `, … (${value.length})` : "");
    const keys = [...new Set(value.filter((v) => !scalar(v)).flatMap((v) => Object.keys(v)))].slice(0, 14);
    return `${head}${keys.join(" | ")}\n${value.slice(0, max).map((v) => scalar(v) ? String(v) : keys.map((k) => cell(v[k])).join(" | ")).join("\n")}${value.length > max ? `\n… ${value.length} rows` : ""}`;
  }
  if (!Object.keys(value).length) return head + "empty";
  const entries = Object.entries(value), flat = entries.filter(([, v]) => scalar(v)), deep = entries.filter(([, v]) => !scalar(v));
  // Lists of the same length side by side, as charts keep them, are columns of one table.
  const lists = deep.flatMap(([k, v]) => Array.isArray(v) ? [[k, v]] : Object.entries(v ?? {}).map(([k2, v2]) => [k2, v2])).filter(([, v]) => Array.isArray(v) && v.length > 2 && v.every(scalar));
  if (lists.length > 1 && lists.length >= deep.length && lists.every(([, v]) => v.length === lists[0][1].length))
    return `${head}${lists.map(([k]) => k).join(" | ")}\n${lists[0][1].slice(0, max).map((_, i) => lists.map(([, v]) => v[i]).join(" | ")).join("\n")}`;
  return [flat.length ? head + flat.map(([k, v]) => `${k} ${v}`).join(", ") : "", ...deep.slice(0, 40).map(([k, v]) => table(v, name ? `${name}.${k}` : k, max))].filter(Boolean).join("\n");
}

/**
 * Facts from one script. `words`: what the question is about; `labels`: element id -> what the user sees on it;
 * `stop`: the time after which it returns what it has.
 * Returns [{ kind: "action" | "shown" | "load" | "function" | "table" | "message", text, hit }], or null when the script can't be parsed.
 */
export function scriptFacts(source, { words = [], labels = {}, stop = Date.now() + 1000 } = {}) {
  let program;
  try { program = parse(source, { ecmaVersion: "latest", sourceType: "module", allowReturnOutsideFunction: true, allowHashBang: true }); }
  catch { try { program = parse(source, { ecmaVersion: "latest", sourceType: "script", allowReturnOutsideFunction: true }); } catch { return null; } }

  // Which name means what, scope by scope.
  const scopes = new Map([[program, new Map()]]), writes = [];
  const scopeOf = (node, functionOnly) => { for (let n = node; n; n = n.parent) if (scopes.has(n) && (!functionOnly || n === program || isFunction(n))) return scopes.get(n); };
  const declare = (pattern, init, scope) => {
    if (!pattern) return;
    if (pattern.type === "Identifier") scope.set(pattern.name, { name: pattern.name, init: scope.get(pattern.name)?.init ?? init, writes: scope.get(pattern.name)?.init && init ? 1 : 0 });
    else if (pattern.type === "AssignmentPattern") declare(pattern.left, undefined, scope);
    else if (pattern.type === "RestElement") declare(pattern.argument, undefined, scope);
    else if (pattern.type === "ObjectPattern") for (const p of pattern.properties) declare(p.value ?? p.argument, init && p.key && !p.computed && p.value.type === "Identifier" ? { type: "MemberExpression", object: init, property: p.key, computed: false, parent: init.parent } : undefined, scope);
    else if (pattern.type === "ArrayPattern") for (const p of pattern.elements) declare(p, undefined, scope);
  };
  const functions = [], states = [], props = [], methods = new Map(), fromPage = new Set(); // methods: name -> function, from classes and Vue's `methods`
  const walk = (node, parent) => {
    node.parent = parent;
    if (node.type === "CallExpression" && node.callee.type === "SequenceExpression") node.callee = node.callee.expressions.at(-1); // (0, react.useState)()
    if (node.type === "VariableDeclarator" && node.id.type === "ArrayPattern" && node.init?.type === "CallExpression") states.push(node);
    if (node.type === "ObjectExpression") props.push(node);
    if (node.type === "MethodDefinition" && node.kind === "method" && !node.computed) methods.set(node.key.name, node.value);
    if (node.type === "Property" && node.value.type === "ObjectExpression" && /^(methods|computed)$/.test(keyOf(node))) for (const m of node.value.properties) if (isFunction(m.value)) { methods.set(keyOf(m), m.value); fromPage.add(m.value); }
    if (isFunction(node)) {
      const own = new Map();
      if (node.type === "FunctionDeclaration" && node.id) declare(node.id, node, scopeOf(parent));
      if (node.type === "FunctionExpression" && node.id) own.set(node.id.name, { name: node.id.name, init: node, writes: 0 });
      scopes.set(node, own);
      node.params.forEach((p, i) => { declare(p, undefined, own); if (p.type === "Identifier") own.get(p.name).param = i; });
      functions.push(node);
    } else if (/^(BlockStatement|For\w*Statement|CatchClause|SwitchStatement)$/.test(node.type) && !(node.type === "BlockStatement" && isFunction(parent))) scopes.set(node, new Map());
    if (node.type === "VariableDeclaration") for (const d of node.declarations) declare(d.id, d.init ?? undefined, node.kind === "var" ? scopeOf(node, true) : scopeOf(node));
    if (node.type === "ClassDeclaration" && node.id) declare(node.id, node, scopeOf(parent));
    if (node.type === "AssignmentExpression" || node.type === "UpdateExpression") writes.push(node);
    each(node, (c) => walk(c, node));
  };
  walk(program, null);
  const find = (name, from) => { for (let n = from; n; n = n.parent) { const b = scopes.get(n)?.get(name); if (b) return b; } };
  for (const w of writes) { const t = w.left ?? w.argument; if (t.type === "Identifier") { const b = find(t.name, w); if (b) b.writes++; } }
  const bound = (node) => { const b = node?.type === "Identifier" ? find(node.name, node) : undefined; return b && !b.writes ? b : undefined; };
  const functionOf = (node) => {
    if (node?.type === "LogicalExpression") return functionOf(node.right); // Vue keeps handlers: cache[0] || (cache[0] = …)
    if (node?.type === "AssignmentExpression") return functionOf(node.right);
    if (node?.type === "MemberExpression" && (node.object.type === "ThisExpression" || (node.object.type === "Identifier" && find(node.object.name, node)?.param === 0))) return methods.get(propOf(node));
    return isFunction(node) ? node : isFunction(bound(node)?.init) ? bound(node).init : undefined;
  };

  // What an expression is worth when the code alone says it: numbers, strings, lists, records, fixed dates.
  const NOTHING = Symbol();
  const known = new Map(), sizes = new WeakMap(); // each expression is worked out once; a value of over 20,000 parts counts as unknown
  const fixed = (node) => {
    if (!node) return NOTHING;
    if (known.has(node)) return known.get(node);
    known.set(node, NOTHING); // also ends a circle of names
    let v = worth(node);
    if (v !== null && typeof v === "object" && !sizes.has(v)) {
      const size = Object.values(v).reduce((n, x) => n + (sizes.get(x) ?? 1), 1);
      if (size > 20_000) v = NOTHING; else sizes.set(v, size);
    }
    known.set(node, v);
    return v;
  };
  const nameFor = ({ parent: p }) => p?.type === "Property" ? keyOf(p) : p?.type === "VariableDeclarator" ? p.id.name : p?.type === "AssignmentExpression" ? propOf(p.left) ?? p.left.name : undefined;
  const worth = (node) => {
    const sub = fixed;
    switch (node.type) {
      case "Literal": return node.regex || node.bigint ? NOTHING : kept(nameFor(node), node.value);
      case "TemplateLiteral": return node.expressions.length ? NOTHING : kept(nameFor(node), node.quasis[0].value.cooked);
      case "Identifier": { if (node.name === "undefined") return undefined; const b = bound(node); return b?.init ? sub(b.init) : NOTHING; }
      case "UnaryExpression": { const v = sub(node.argument); return v === NOTHING ? NOTHING : node.operator === "-" ? -v : node.operator === "!" && typeof v !== "object" ? !v : node.operator === "void" ? undefined : NOTHING; }
      case "BinaryExpression": { const a = sub(node.left), b = sub(node.right); if (typeof a !== "number" || typeof b !== "number") return NOTHING; return { "+": a + b, "-": a - b, "*": a * b, "/": a / b }[node.operator] ?? NOTHING; }
      case "ArrayExpression": { const list = node.elements.map((e) => sub(e)); return list.some((v) => v === NOTHING) ? NOTHING : list; }
      case "ObjectExpression": {
        const out = {};
        for (const p of node.properties) {
          const key = p.type === "Property" ? keyOf(p) : undefined;
          if (key === undefined) return NOTHING;
          let v = sub(p.value);
          if (v === NOTHING && isFunction(p.value) && p.value.expression && p.value.params.length) v = `${p.value.params.map((x) => x.name ?? "…").join(", ")} → ${show(p.value.body)}`;
          if (v === NOTHING) return NOTHING;
          if (v !== undefined) out[key] = v;
        }
        return out;
      }
      case "MemberExpression": { const o = sub(node.object), k = node.computed ? sub(node.property) : node.property.name; return o !== NOTHING && o !== null && typeof o === "object" && k !== NOTHING && Object.hasOwn(o, k) ? o[k] : NOTHING; }
      case "CallExpression": case "NewExpression": {
        const args = node.arguments.map((a) => sub(a)), name = node.callee.type === "Identifier" ? node.callee.name : `${node.callee.object?.name}.${propOf(node.callee)}`;
        if (!args.length || args.some((v) => v === NOTHING || typeof v === "object")) return NOTHING;
        const time = name === "Date.UTC" ? Date.UTC(...args) : /^(Date|Date\.parse)$/.test(name) && args.length === 1 ? new Date(args[0]).getTime() : NaN;
        return time > 0 ? new Date(time).toISOString().replace(".000Z", "Z") : NOTHING;
      }
    }
    return NOTHING;
  };

  // An expression in words, with names replaced by what they stand for.
  const names = new Map(); // parameters while a helper function is written out where it is called
  // The words next to a field in React or Vue code: its own label, or the text beside it.
  const prop = (o, key) => o.properties.find((x) => x.type === "Property" && keyOf(x) === key)?.value;
  const beside = (o) => {
    for (const k of ["aria-label", "label", "placeholder"]) { const v = prop(o, k) && fixed(prop(o, k)); if (typeof v === "string") return v; }
    const row = o.parent?.type === "CallExpression" && o.parent.parent?.type === "ArrayExpression" ? o.parent.parent.elements : [];
    return row.map((e) => e?.type === "Literal" && typeof e.value === "string" ? e.value.trim() : "").filter(Boolean).join(" ") || [prop(o, "name"), prop(o, "id")].map((n) => n && fixed(n)).find((v) => typeof v === "string") || "";
  };
  const setters = new Map(); // React: the function that changes a value -> what the user knows the value as
  function nameStates() {
    const shown = new Map(), fields = new Map();
    for (const o of props) {
      for (const k of ["value", "checked"]) { const b = bound(prop(o, k)); if (b && !fields.has(b)) { const l = beside(o); if (l) fields.set(b, `"${cut(l, 40)}"${k === "checked" ? " is ticked" : ""}`); } }
      const inside = prop(o, "children"); for (const e of inside?.type === "ArrayExpression" ? inside.elements : [inside]) { const b = bound(e); if (b) shown.set(b, true); }
    }
    for (const { id, init } of states) if ((propOf(init.callee) ?? init.callee.name) === "useState" && id.elements[0]?.type === "Identifier") {
      const value = bound(id.elements[0]), first = fixed(init.arguments[0]), set = bound(id.elements[1]);
      if (!value) continue;
      const name = fields.get(value) ?? (first !== NOTHING && typeof first !== "object" ? `${value.name} (at first ${JSON.stringify(first)})` : value.name);
      names.set(value, name);
      if (set) setters.set(set, shown.has(value) && !fields.has(value) ? "the page shows" : `${name.replace(/ \(at first.*| is ticked$/, "")} becomes`);
    }
  }
  const LOOKUP = /^(getElementById|querySelector|querySelectorAll|getElementsByClassName|getElementsByName|closest)$/;
  let depth = 0, work = 0; // work: looks taken for the current fact
  function element(node) {
    if (node?.type !== "CallExpression" || !node.arguments.length) return undefined;
    const name = propOf(node.callee), text = () => { const v = fixed(node.arguments[0]); return typeof v === "string" ? v : names.get(bound(node.arguments[0])); };
    if (LOOKUP.test(name ?? "")) {
      const v = text(); if (typeof v !== "string") return undefined;
      const id = name === "getElementById" ? v : /^#([\w-]+)$/.exec(v)?.[1];
      return id ? `#${id}` : name === "getElementsByClassName" ? `.${v}` : v;
    }
    if (/^(\$|jQuery)$/.test(node.callee.name ?? "") && !functionOf(node.callee)) { const v = text(); return typeof v === "string" && v.length < 100 && !v.startsWith("<") ? v : undefined; }
  }
  /** Runs `use` with a helper's parameters standing for the arguments of this call. */
  function within(fn, args, use) {
    const set = fn.params.map((p, i) => [p.type === "Identifier" ? scopes.get(fn).get(p.name) : undefined, args[i]]).filter(([b, a]) => b && a && !b.writes);
    const values = set.map(([b, a]) => { if (typeof a === "string") return [b, a]; const v = fixed(a); return [b, typeof v === "string" ? v : show(a)]; });
    const old = values.map(([b]) => names.get(b));
    values.forEach(([b, v]) => names.set(b, v));
    try { return use(); } finally { values.forEach(([b], i) => old[i] === undefined ? names.delete(b) : names.set(b, old[i])); }
  }
  const WORDS = { "===": "=", "==": "=", "!==": "≠", "!=": "≠", "&&": "and", "||": "or", "??": "or, if missing,", "*": "×", "<=": "≤", ">=": "≥" };
  const FLIP = { "<": ">", ">": "<", "<=": ">=", ">=": "<=" };
  const loose = (n) => /^(LogicalExpression|ConditionalExpression|BinaryExpression|SequenceExpression)$/.test(n?.type ?? "");
  const wrap = (n) => { const t = show(n); return loose(n) && / /.test(t) && !/^\(.*\)$/.test(t) ? `(${t})` : t; };
  function not(node) {
    if (node.type === "UnaryExpression" && node.operator === "!") return show(node.argument);
    const flip = { "===": "!==", "==": "!=", "!==": "===", "!=": "==", "<": ">=", ">": "<=", "<=": ">", ">=": "<" }[node.operator];
    if (node.type === "BinaryExpression" && flip) return show({ ...node, operator: flip });
    if (node.type === "LogicalExpression" && node.operator !== "??") { const side = (n) => { const t = not(n); return / (and|or) /.test(t) ? `(${t})` : t; }; return `${side(node.left)} ${node.operator === "&&" ? "or" : "and"} ${side(node.right)}`; }
    const text = show(node);
    return / is ticked$/.test(text) ? text.replace(/ticked$/, "not ticked") : / matches \/\S*$/.test(text) ? text.replace(/ matches (\/\S*)$/, " doesn't match $1") : / (starts|ends) with "[^"]*"$/.test(text) ? text.replace(/ (start|end)s with ("[^"]*")$/, " doesn't $1 with $2") : / has the style "[^"]*"$/.test(text) ? text.replace(/ has (the style "[^"]*")$/, " doesn't have $1") : `not ${wrap(node)}`;
  }
  function show(node) {
    if (!node) return "nothing";
    if (++work > 4000) return "…";
    if (++depth > 30) { depth--; return "…"; }
    try { return cut(plain(node), 400); } finally { depth--; }
  }
  function plain(node) {
    const el = element(node);
    if (el) return el;
    if (node.type !== "Identifier" || !names.has(bound(node))) {
      const v = fixed(node);
      if (Array.isArray(v) && v.length > 1 && v.every((x) => x && typeof x === "object" && !Array.isArray(x))) return `the table ${cut(Object.keys(v[0]).join("/"), 60)}`;
      if (v !== NOTHING) return typeof v === "string" ? JSON.stringify(v) : v !== null && typeof v === "object" ? (/^\d+$/.test(propOf(node) ?? "") ? `row ${+propOf(node) + 1} of ${propOf(node.object) ?? "the list"}` : undefined) ?? propOf(node) ?? cut(tableText(v).replace(/\n/g, "; "), 100) : String(v);
    }
    switch (node.type) {
      case "Literal": return node.regex ? node.raw : String(node.raw);
      case "TemplateLiteral": return `"${node.quasis.map((q, i) => q.value.cooked + (node.expressions[i] ? `{${show(node.expressions[i])}}` : "")).join("")}"`;
      case "Identifier": {
        const b = bound(node), given = names.get(b);
        if (given !== undefined) return given;
        if (!b) return node.name;
        if (b.init && !isFunction(b.init) && b.init.type !== "ClassDeclaration") { const t = show(b.init); return t.length <= MAX ? (loose(b.init) ? `(${t})` : t) : node.name; }
        return node.name;
      }
      case "MemberExpression": {
        const p = propOf(node), o = node.object;
        if (p === undefined) { const t = show(o); return `${/ /.test(t) ? `{${t}}` : t || "the list"} for ${show(node.property)}`; }
        if (/^(target|currentTarget)$/.test(p)) return "it";
        if (o.type === "MemberExpression" && propOf(o) === "dataset") return `${show(o.object)}'s data-${p}`;
        if (/^(value|current|innerHTML)$/.test(p) && /^(#|\.|\[|it$)/.test(show(o))) return show(o);
        if (p === "checked") return `${show(o)} is ticked`;
        if (p === "length") return `length of ${wrap(o)}`;
        const from = fixed(o);
        if (from !== NOTHING && from !== null && typeof from === "object") return `${propOf(o) ?? ""}.${p}`.replace(/^\./, "");
        return `${wrap(o)}.${p}`;
      }
      case "ChainExpression": case "AwaitExpression": case "ParenthesizedExpression": return show(node.expression ?? node.argument);
      case "UnaryExpression": return node.operator === "!" ? not(node.argument) : node.operator === "+" ? show(node.argument) : `${node.operator}${/\w/.test(node.operator) ? " " : ""}${wrap(node.argument)}`;
      case "BinaryExpression": {
        if ((node.left.type === "Literal" || (node.left.type === "UnaryExpression" && node.left.operator === "void")) && node.right.type !== "Literal" && /^[=!<>]/.test(node.operator)) return `${wrap(node.right)} ${WORDS[FLIP[node.operator] ?? node.operator] ?? FLIP[node.operator]} ${wrap(node.left)}`;
        return `${wrap(node.left)} ${WORDS[node.operator] ?? node.operator} ${wrap(node.right)}`;
      }
      case "LogicalExpression": { const side = (n) => { const t = show(n); return n.type === "LogicalExpression" && n.operator === node.operator ? t : / (and|or) | if /.test(t) ? `(${t})` : t; }; return `${side(node.left)} ${WORDS[node.operator]} ${side(node.right)}`; }
      case "ConditionalExpression": return `${wrap(node.consequent)} if ${show(node.test)}, else ${show(node.alternate)}`;
      case "SequenceExpression": return show(node.expressions.at(-1));
      case "AssignmentExpression": return show(node.right);
      case "NewExpression": return `new ${show(node.callee)}(${node.arguments.map(show).join(", ")})`;
      case "ObjectExpression": return `{${node.properties.slice(0, 8).map((p) => p.type === "Property" ? `${keyOf(p) ?? "…"}: ${isFunction(p.value) ? "…" : show(p.value)}` : "…").join(", ")}}`;
      case "ArrayExpression": return `[${node.elements.slice(0, 8).map((e) => e ? show(e) : "").join(", ")}]`;
      case "ArrowFunctionExpression": case "FunctionExpression": return node.expression ? show(node.body) : "…";
      case "SpreadElement": return `all of ${show(node.argument)}`;
      case "ThisExpression": return "it";
      case "CallExpression": {
        const { callee, arguments: args } = node, p = propOf(callee), o = callee.object, fn = functionOf(callee);
        if (fn && isFunction(callee)) return "the result";
        if (fn) {
          const returned = fn.expression ? fn.body : fn.body.body?.length === 1 && fn.body.body[0].type === "ReturnStatement" ? fn.body.body[0].argument : undefined;
          if (returned && depth < 25) { const t = within(fn, args, () => element(returned) ?? show(returned)); if (t.length <= MAX) return loose(returned) ? `(${t})` : t; }
          used.add(fn);
          return `${title(fn)}(${args.map(show).join(", ")})`;
        }
        if (p === "test" && args.length === 1) return `${show(args[0])} matches ${show(o)}`;
        if (p === "match" && args.length === 1) return `${show(o)} matches ${show(args[0])}`;
        if (p === "startsWith" || p === "endsWith") return `${show(o)} ${p === "startsWith" ? "starts" : "ends"} with ${show(args[0])}`;
        if (p === "includes") return `${show(o)} contains ${show(args[0])}`;
        if (/^(trim|toString|toLocaleString|valueOf|toFixed|preventDefault|json)$/.test(p ?? "") || (/^(Number|String|parseInt|parseFloat|Boolean)$/.test(callee.name ?? "") && args.length)) return show(p ? o : args[0]);
        if (callee.name === "confirm" || (p === "confirm" && o.name === "window")) return `the user confirms ${show(args[0])}`;
        if (o?.name === "Math") return `${p}(${args.map(show).join(", ")})`;
        if (o?.name === "Date" && p === "now") return "now";
        if (p === "find" && isFunction(args[0]) && args[0].expression && Array.isArray(fixed(o))) return `the row with ${within(args[0], ["its"], () => show(args[0].body)).replace(/\bits\./g, "")} in ${show(o)}`;
        if ((p ?? callee.name) === "useMemo" && functionOf(args[0])?.expression) return show(functionOf(args[0]).body);
        if (/^(find|filter|some|every|map)$/.test(p ?? "") && isFunction(args[0]) && args[0].expression) return `${show(o)} ${{ find: "entry where", filter: "entries where", some: "has one where", every: "all have", map: "each as" }[p]} ${within(args[0], ["entry"], () => show(args[0].body))}`;
        if (p === "join") return `${show(o)}, joined`;
        if (/^(\$|jQuery)$/.test(callee.name ?? "") && args.length === 1 && args[0].type !== "Literal") return show(args[0]);
        if (p === "stringify" && o.name === "JSON") return show(args[0]);
        if (p === "hasClass" || (p === "contains" && propOf(o) === "classList")) return `${show(p === "hasClass" ? o : o.object)} has the style ${show(args[0])}`;
        if (p === "val" && !args.length) return show(o);
        if (p === "is" && fixed(args[0]) === ":checked") return `${show(o)} is ticked`;
        if (/^(getAttribute|data|attr)$/.test(p ?? "") && args.length === 1) return `${show(o)}'s ${String(fixed(args[0]) === NOTHING ? "attribute" : fixed(args[0]))}`;
        return `${p ? `${wrap(o)}.${p}` : show(callee)}(${args.map((a) => isFunction(a) && !a.expression ? "…" : show(a)).join(", ")})`;
      }
    }
    return cut(source.slice(node.start, node.end).replace(/\s+/g, " "), 60);
  }
  const low = (t) => t.toLowerCase();
  const covered = new Set(); // functions whose steps are told where they are called
  const used = new Set(); // functions a fact mentions by name
  const numbers = new Map(); // functions without a readable name
  const title = (fn) => {
    const name = fn.id?.name ?? fn.parent?.id?.name ?? (/^(Property|MethodDefinition|PropertyDefinition)$/.test(fn.parent?.type) ? keyOf(fn.parent) : undefined);
    if (name?.length > 2) return name;
    if (!numbers.has(fn)) numbers.set(fn, `helper${numbers.size + 1}`);
    return numbers.get(fn);
  };

  // What a piece of code does: [{ when: [conditions], what }].
  const seconds = (ms) => typeof ms === "number" ? ms >= 1000 ? `${ms / 1000} s` : `${ms} ms` : "a while";
  const ends = (s) => !!s && (/^(Return|Throw|Continue|Break)Statement$/.test(s.type) || (s.type === "BlockStatement" && ends(s.body.at(-1))));
  function steps(fn, stack = []) {
    if (Date.now() > stop) return [];
    if (stack.length < 2) work = 0;
    const out = [], add = (when, what) => { if (what && out.length < 40) out.push({ when, what: cut(what, 300) }); };
    const run = (f, when, args = [], result) => {
      const target = functionOf(f);
      if (!target) return add(when, `runs ${show(f)}`);
      if (stack.includes(target) || stack.length > 3) return;
      covered.add(target);
      within(target, args, () => { for (const s of steps(target, [...stack, target])) if (!/^gives /.test(s.what)) add([...when, ...s.when], s.what); else if (result) add([...when, ...s.when], s.what.replace("gives", "the result is")); });
    };
    const block = (list, when) => { for (const s of list) when = statement(s, when) ?? when; };
    const statement = (s, when) => {
      if (!s || isFunction(s)) return;
      switch (s.type) {
        case "BlockStatement": block(s.body, when); return;
        case "ExpressionStatement": expression(s.expression, when); return;
        case "ReturnStatement": {
          const list = s.argument?.type === "SequenceExpression" ? s.argument.expressions : s.argument ? [s.argument] : [];
          for (const e of list.slice(0, -1)) expression(e, when);
          if (list.length && !effects(list.at(-1), when)) add(when, `gives ${show(list.at(-1))}`);
          return;
        }
        case "ThrowStatement": add(when, `fails with ${show(s.argument)}`); return;
        case "VariableDeclaration":
          for (const d of s.declarations) if (d.init) { const b = d.id.type === "Identifier" ? find(d.id.name, d) : undefined; if (!effects(d.init, when) && b?.writes && !isFunction(d.init) && !plainStart(d.id, d.init)) add(when, `${d.id.name} = ${show(d.init)}`); }
          return;
        case "IfStatement": {
          statement(s.consequent, [...when, show(s.test)]);
          if (s.alternate) statement(s.alternate, [...when, not(s.test)]);
          return ends(s.consequent) ? [...when, not(s.test)] : ends(s.alternate) ? [...when, show(s.test)] : undefined;
        }
        case "TryStatement": statement(s.block, when); if (s.handler) s.handler.body.body.length ? statement(s.handler.body, [...when, "on an error"]) : add([...when, "on an error"], "nothing is shown"); if (s.finalizer) statement(s.finalizer, when); return;
        case "SwitchStatement": for (const c of s.cases) block(c.consequent, [...when, c.test ? `${show(s.discriminant)} = ${show(c.test)}` : "none of these cases"]); return;
        case "ForOfStatement": case "ForInStatement": statement(s.body, [...when, `for each of ${show(s.right)}`]); return;
        case "ForStatement": case "WhileStatement": case "DoWhileStatement": statement(s.body, [...when, "repeatedly"]); return;
        case "LabeledStatement": statement(s.body, when); return;
      }
    };
    const plainStart = (id, init) => { const v = fixed(init); return id.name.length < 3 && (v === null || typeof v !== "object") && v !== NOTHING; }; // let s = null
    /** True when the expression did something worth a line. */
    const effects = (e, when) => { const n = out.length; expression(e, when, true); return out.length > n; };
    const expression = (e, when, value) => {
      if (!e || isFunction(e) || ++work > 4000) return;
      switch (e.type) {
        case "AwaitExpression": case "ChainExpression": case "UnaryExpression": case "SpreadElement": expression(e.argument ?? e.expression, when, value); return;
        case "SequenceExpression": for (const x of e.expressions) expression(x, when, value); return;
        case "LogicalExpression":
          if (e.operator === "&&" && e.right.type === "CallExpression" && e.left.type === "MemberExpression" && propOf(e.left) === propOf(e.right.callee)) return expression(e.right, when, value); // a.save && a.save()
          effects(e.left, when); expression(e.right, [...when, e.operator === "&&" ? show(e.left) : e.operator === "||" ? not(e.left) : `${show(e.left)} is missing`], value); return;
        case "ConditionalExpression": expression(e.consequent, [...when, show(e.test)], value); expression(e.alternate, [...when, not(e.test)], value); return;
        case "AssignmentExpression": return assignment(e, when);
        case "UpdateExpression": add(when, `${show(e.argument)} ${e.operator === "++" ? "goes up by 1" : "goes down by 1"}`); return;
        case "CallExpression": case "NewExpression": return call(e, when, value);
        case "MemberExpression": expression(e.object, when, true); return;
        case "BinaryExpression": effects(e.left, when); effects(e.right, when); return;
      }
    };
    const assignment = (e, when) => {
      const { left, right } = e, p = propOf(left), op = e.operator === "=" ? "=" : e.operator.replace("=", " by");
      if (isFunction(right) || /^on[a-z]+$/.test(p ?? "")) return;
      const did = effects(right, when);
      if (did && right.type === "CallExpression" && !isFunction(right.callee)) return; // a timer or a request, already told
      if (left.name === "location" || p === "location" || (p === "href" && /location/.test(show(left.object)))) return add(when, `goes to ${show(right)}`);
      if (/^(textContent|innerText|innerHTML|outerHTML)$/.test(p ?? "")) return add(when, `${show(left.object)} shows ${show(right)}`);
      if (/^(disabled|hidden|checked)$/.test(p ?? "")) { const v = fixed(right), state = { disabled: "greyed out", hidden: "hidden", checked: "ticked" }[p]; return add(when, `${show(left.object)} is ${v === true ? "" : v === false ? "not " : ""}${state}${typeof v === "boolean" ? "" : ` when ${show(right)}`}`); }
      if (op !== "=" && /^[-+*/] by$/.test(op)) return add(when, `${show(left)} ${{ "+": "goes up by", "-": "goes down by", "*": "is multiplied by", "/": "is divided by" }[op[0]]} ${show(right)}`);
      const target = left.type === "Identifier" ? left.name : left.type === "MemberExpression" ? show(left) : undefined;
      if (target && right.type !== "ClassExpression") add(when, `${cut(target, 60)} = ${show(right)}`);
    };
    const request = (method, url, body) => `sends ${method} ${show(url).replace(/^"(.*)"$/, "$1")}${body ? ` with ${show(body)}` : ""}`;
    const call = (e, when, value) => {
      const { callee, arguments: args } = e, p = propOf(callee), o = callee.object, name = callee.name;
      if (element(e)) return;
      if (isFunction(callee)) return run(callee, when, args, value); // (() => { … })()
      if (/^(then|catch|finally)$/.test(p ?? "") && args.length) {
        expression(o, when, true);
        const good = functionOf(args[0]), bad = p === "catch" ? good : functionOf(args[1]);
        if (p !== "catch" && good) run(good, [...when, "it answers"], ["answer"]);
        if (bad) !bad.expression && !bad.body.body.length ? add([...when, "it fails"], "nothing is shown") : run(bad, [...when, "it fails"], ["error"]);
        return;
      }
      if (name === "fetch" || (p === "fetch" && o.name === "window")) {
        const options = args[1]?.type === "ObjectExpression" ? args[1].properties : [], of = (k) => options.find((x) => x.key && keyOf(x) === k)?.value, m = fixed(of("method"));
        return add(when, request(typeof m === "string" ? m.toUpperCase() : "GET", args[0], of("body")));
      }
      if (/^(get|post|put|patch|delete)$/.test(p ?? "") && /^(axios|\$|jQuery|http|api|client)$/i.test(o.name ?? "") && args.length) return add(when, request(p.toUpperCase(), args[0], p === "get" ? undefined : args[1]));
      if (p === "open" && args.length > 1 && typeof fixed(args[0]) === "string" && /^[A-Z]+$/i.test(fixed(args[0]))) return add(when, request(fixed(args[0]).toUpperCase(), args[1]));
      if (p === "sendBeacon") return add(when, request("POST", args[0], args[1]));
      if (p === "setItem" && args.length === 2) return add(when, `keeps ${show(args[1])} as ${show(args[0])} in ${/session/.test(show(o)) ? "this tab, until it is closed" : "this browser"}`);
      if (p === "getItem") return add(when, `reads ${show(args[0])} back from ${/session/.test(show(o)) ? "this tab" : "this browser"}`);
      if (/^(setTimeout|setInterval|requestAnimationFrame)$/.test(name ?? p ?? "")) { if (/Timeout|Interval/.test(name ?? p)) run(args[0], [...when, `${/Timeout/.test(name ?? p) ? "after" : "every"} ${seconds(fixed(args[1]))}`]); else run(args[0], when); return; }
      if (p === "ajax" && /^(\$|jQuery)$/.test(o.name ?? "") && args.at(-1)?.type === "ObjectExpression") {
        const of = (...keys) => args.at(-1).properties.find((x) => x.key && keys.includes(keyOf(x)))?.value, m = fixed(of("type", "method"));
        add(when, request(typeof m === "string" ? m.toUpperCase() : "GET", of("url") ?? args[0], of("data")));
        for (const [f, then] of [[of("success"), "it answers"], [of("error"), "it fails"]]) if (functionOf(f)) run(f, [...when, then], [then === "it answers" ? "answer" : "error"]);
        return;
      }
      if (/^(show|hide)$/.test(p ?? "")) return add(when, `${show(o)} is ${p === "show" ? "shown" : "hidden"}`);
      if (/^(text|html)$/.test(p ?? "") && args.length === 1) return add(when, `${show(o)} shows ${show(args[0])}`);
      if (/^(prop|attr|setAttribute)$/.test(p ?? "") && args.length === 2) return add(when, fixed(args[0]) === "disabled" ? `${show(o)} is ${fixed(args[1]) === false ? "not " : ""}greyed out${fixed(args[1]) === NOTHING ? ` when ${show(args[1])}` : ""}` : `${show(o)}'s ${String(fixed(args[0]) === NOTHING ? "attribute" : fixed(args[0]))} = ${show(args[1])}`);
      if (/^(alert|prompt)$/.test(name ?? "")) return add(when, `pops up ${show(args[0])}`);
      if (name === "confirm" || /^(addEventListener|on|preventDefault|stopPropagation|clearTimeout|removeEventListener)$/.test(p ?? name ?? "")) return; // handlers are facts of their own
      if (/^(forEach|map|each)$/.test(p ?? "") && functionOf(args[0])) return run(args[0], [...when, `for each of ${show(o)}`], ["entry"]);
      if (o && propOf(o) === "classList" && args.length) return add(when, `${show(o.object)} ${{ add: "gets", remove: "loses", toggle: "switches" }[p] ?? p} the style ${args.map(show).join(", ")}`);
      if (/^(submit|reset|focus|click|showModal|close|remove|reload|scrollIntoView|play|pause)$/.test(p ?? "")) return add(when, `${show(o)}: ${p}`);
      if (p === undefined && callee.computed && o?.type === "ThisExpression") return add(when, `runs the method named by ${show(callee.property)}`);
      if (/^(assign|replace)$/.test(p ?? "") && /(^|\.)location$/.test(show(o))) return add(when, `goes to ${show(args[0])}`);
      const setter = setters.get(bound(callee));
      if (setter) return add(when, `${setter} ${show(args[0])}`);
      const fn = functionOf(callee);
      if (fn) { if (value && fn.expression && !/Call|Assignment/.test(fn.body.type)) return; if (value) { used.add(fn); return; } return run(callee, when, args); }
      expression(o, when, true);
      for (const a of args) if (!isFunction(a)) expression(a, when, true);
      if (!value && p && p.length > 3 && !/^(push|concat|call|apply|bind|slice|join|keys|assign|create|json|text|toString|preventDefault|define\w*|log|warn|error|info|debug)$/.test(p)) add(when, `calls ${cut(show(e), 120)}`);
    };
    if (fn.type === "Program") block(fn.body, []);
    else if (fn.expression) { expression(fn.body, []); if (!out.length) add([], `gives ${show(fn.body)}`); }
    else block(fn.body.body, []);
    return out;
  }
  const MEMO = /\.c\(\d+\)\.\d+/, DOES = /^(\s*- )?(sends|goes to|keeps|reads|pops up|fails with|it\.\w+ = "|runs the method)| (shows|(gets|loses|switches) the style|is (not )?(greyed out|hidden|shown|ticked))/m; // MEMO: React's compiled cache checks
  /** `only`: leave out steps that neither have one of the words nor do something the user could notice. */
  const lines = (list, only) => {
    list = list.filter(({ what }) => !MEMO.test(what)).map(({ when, what }) => ({ when: when.filter((w) => !MEMO.test(w)), what }));
    if (only) list = list.filter(({ when, what }) => when.length < 6 && (DOES.test(what) || words.some((w) => low([...when, what].join(" ")).includes(w))));
    const told = new Set(), out = [];
    let before = "";
    for (const { when, what } of list) {
      const all = [...new Set(when)].filter((w) => !/^(typeof |window\.[\w.]+$)/.test(w)); // checks of the browser, not of the page
      const around = all.filter((w) => /^(it answers|it fails|after |every |on an error|for each|repeatedly)/.test(w)), only = all.filter((w) => !around.includes(w));
      const head = [around.join(", "), only.length ? `only if ${only.join("; ")}` : ""].filter(Boolean).join(", ");
      if (told.has(head + what)) continue;
      told.add(head + what);
      if (head && head !== before) out.push(`- ${head}:`);
      out.push(`${head ? "  " : ""}- ${what}`);
      before = head;
    }
    return out.join("\n");
  };

  const facts = [];
  const add = (kind, text, at) => { const near = at ? low(source.slice(at.start, Math.min(at.end, at.start + 20_000))) : ""; const hit = words.filter((w) => low(text).includes(w) || near.includes(w)).length;
    // In a large file most functions are a library's: only those that do something noticeable, or give a text, say anything about the page.
    if (kind === "function" ? DOES.test(text.replace(/^\s*- fails with.*$/gm, "")) || /gives "/.test(text) || fromPage.has(at) : hit || kind !== "action" || DOES.test(text)) return facts.push({ kind, text, hit }); };
  const label = (el) => { const l = labels[/^#([\w-]+)$/.exec(el)?.[1]]; return l ? `${el} (${l})` : typeof labels[el] === "string" ? `#${el} (${labels[el]})` : el; }; // place.onclick: an id is also a global name
  const written = new Set();
  const onEvent = (event, target, handler, at) => {
    const fn = functionOf(handler);
    if (!fn || written.has(fn) || /^(update:.*|message|error|unhandledrejection|visibilitychange|pagehide|beforeunload|scroll|resize|mousemove|touch\w*|pointer\w*)$/.test(event) && !words.length) return;
    const text = lines(steps(fn, [fn]));
    if (!text || /^- .* becomes it$/.test(text)) return; // a field that only holds what is typed
    written.add(fn);
    add("action", `On ${event} of ${label(target)}:\n${text}`, at);
  };
  // Where the words are, so that a part of the file is checked without reading it again.
  const places = [], all = low(source);
  for (const w of words) for (let i = all.indexOf(w); i >= 0; i = all.indexOf(w, i + 1)) places.push([i, i + w.length]);
  places.sort((a, b) => a[0] - b[0]);
  const wanted = (node) => {
    let a = 0, b = places.length;
    while (a < b) { const m = (a + b) >> 1; if (places[m][0] < node.start) a = m + 1; else b = m; }
    return places[a]?.[1] <= node.end;
  };
  const small = source.length < 40_000; // everything in it is worth a look; in a larger file only what the words lead to
  const visit = (node) => {
    if ((!small && !wanted(node) && !(node.type === "ObjectExpression" && node.parent?.type === "CallExpression" && wanted(node.parent))) || Date.now() > stop) return;
    if (isFunction(node) || node.type === "CallExpression") work = 0;
    if (node.type === "CallExpression") {
      const p = propOf(node.callee), a = node.arguments;
      if (p === "addEventListener" && a.length > 1 && typeof fixed(a[0]) === "string") {
        let target = show(node.callee.object);
        const fn = node.parent && [...ancestors(node)].find(isFunction), loop = fn?.parent?.type === "CallExpression" && propOf(fn.parent.callee) === "forEach" ? fn.parent : undefined;
        if (loop && fn.params[0]?.name === node.callee.object.name) {
          const over = loop.callee.object;
          if (over.type === "ArrayExpression" && fixed(over) !== NOTHING) for (const item of fixed(over)) { names.set(scopes.get(fn).get(fn.params[0].name), String(item)); }
          target = over.type === "ArrayExpression" ? over.elements.map(show).join(", ") : show(over);
          if (over.type !== "ArrayExpression") names.set(scopes.get(fn).get(fn.params[0].name), "it");
        } else if (loop && fixed(loop.callee.object) !== NOTHING) target = [].concat(fixed(loop.callee.object)).map((v) => within(fn, [{ type: "Literal", value: v, raw: JSON.stringify(v) }], () => show(node.callee.object))).join(", ");
        if (target === "document" && fixed(a[0]) === "DOMContentLoaded") { const fn2 = functionOf(a[1]); if (fn2) loaded.push(...steps(fn2, [fn2])); }
        else onEvent(fixed(a[0]), target, a[1], node);
      } else if (p === "useEffect" && functionOf(a[0])) loaded.push(...steps(functionOf(a[0]), [functionOf(a[0])]));
      else if (p === "on" && a.length > 1 && typeof fixed(a[0]) === "string" && element(node.callee.object)) onEvent(fixed(a[0]), typeof fixed(a[1]) === "string" ? fixed(a[1]) : element(node.callee.object), a.at(-1), node);
      else if (/^(click|submit|change|input)$/.test(p ?? "") && functionOf(a[0]) && element(node.callee.object)) onEvent(p, element(node.callee.object), a[0], node);
    } else if (node.type === "AssignmentExpression" && /^on[a-z]+$/.test(propOf(node.left) ?? "")) onEvent(propOf(node.left).slice(2), show(node.left.object), node.right, node);
    else if (node.type === "ObjectExpression") {
      const handler = node.properties.find((x) => x.type === "Property" && /^on[A-Z]/.test(keyOf(x) ?? "") && functionOf(x.value));
      if (handler) { // a component's props: the words on it name it
        const text = (n) => { const v = n && fixed(n); return typeof v === "string" ? v : Array.isArray(n?.elements) ? n.elements.map(text).filter(Boolean).join(" ") : n?.type === "CallExpression" ? text(n.arguments[1]?.properties?.find((x) => keyOf(x) === "children")?.value) : ""; };
        const of = (k) => text(node.properties.find((x) => x.type === "Property" && keyOf(x) === k)?.value);
        const more = node.properties.find((x) => x.type === "Property" && keyOf(x) === "disabled")?.value;
        const next = node.parent?.type === "CallExpression" ? node.parent.arguments[node.parent.arguments.indexOf(node) + 1] : undefined; // Vue: h("button", { onClick }, "Save")
        const name = of("children") || (next && text(next)) || beside(node) || of("title") || "an unnamed part";
        onEvent(low(keyOf(handler).slice(2)), `"${cut(name, 60)}"${more && fixed(more) === NOTHING ? ` (greyed out when ${show(more)})` : ""}`, handler.value, node);
      }
    }
    if (/^(ObjectExpression|ArrayExpression)$/.test(node.type)) {
      const v = fixed(node), size = v === NOTHING ? 0 : JSON.stringify(v)?.length ?? 0;
      if (size > 12 && Object.keys(v).length > (Array.isArray(v) && typeof v[0] !== "object" ? 3 : 1)) {
        const key = node.parent?.type === "Property" ? keyOf(node.parent) : node.parent?.type === "VariableDeclarator" && node.parent.id.name?.length > 2 ? node.parent.id.name : "";
        const text = tableText(v, key), all = text.split("\n");
        // From a long table, only the rows with one of the words.
        add("table", all.length > 60 || text.length > 2500 ? cut([all[0], ...all.slice(1).filter((l) => words.some((w) => low(l).includes(w)))].map((l) => cut(l, 400)).slice(0, 40).join("\n"), 2500) : text, node);
        return;
      }
    }
    if (node.type === "Literal" && typeof node.value === "string" && !small && /\S\s+\S+\s+\S/.test(node.value) && !/[{}<>;=]|^[a-z]\w*( [a-z]\w*){5,}$/.test(node.value)) add("message", `"${cut(node.value, 300)}"`, node);
    each(node, visit);
  };
  function* ancestors(node) { for (let n = node.parent; n; n = n.parent) yield n; }
  const lookup = (fn) => { const e = fn.expression ? fn.body : fn.body.body?.[0]?.argument; return e?.type === "CallExpression" && LOOKUP.test(propOf(e.callee) ?? ""); }; // i = (id) => document.getElementById(id)
  const loaded = [];
  nameStates();
  visit(program);
  // Text drawn with a worked-out value in it, ["Total $", price(…)]: no button leads to those, so all of them are looked at.
  const jsx = (n) => /jsx|createElement/i.test(propOf(n?.callee) ?? n?.callee?.name ?? "");
  const workedOut = (e) => { const v = bound(e)?.init ?? (/^toFixed|^toLocaleString/.test(propOf(e?.callee) ?? "") ? bound(e.callee.object)?.init ?? e : e); return /^(Call|Binary|Conditional)Expression$/.test(v?.type) && !/^use(State|Ref|Context)$/.test(propOf(v.callee) ?? ""); };
  for (const o of props) {
    const parts = o.parent?.type === "CallExpression" && prop(o, "children")?.elements;
    if (!parts || Date.now() > stop || !parts.some((e) => e?.type === "Literal") || parts.some((e) => !e || jsx(e)) || !parts.some(workedOut)) continue;
    work = 0;
    add("shown", `The page shows: ${parts.map((e) => e.type === "Literal" ? String(e.value) : `{${show(e)}}`).join("")}`, o);
  }
  const load = lines([...(small ? steps(program) : []), ...loaded]);
  if (load) add("load", `When the page loads:\n${load}`);
  // In a large file, the smallest functions around the words, unless a handler already covers them.
  const near = small ? [] : functions.filter((fn) => fn.end - fn.start < 4000 && wanted(fn));
  const inner = new Set(near); // a function inside another comes later in the list, so the outer one is dropped
  for (const fn of near) { const out = [...ancestors(fn)].find((a) => inner.has(a)); if (out) inner.delete(out); }
  for (const fn of near) if (Date.now() < stop && inner.has(fn) && !written.has(fn) && !covered.has(fn) && ![...ancestors(fn)].some((a) => written.has(a))) {
    const text = lines(steps(fn, [fn]), true);
    if (text && words.some((w) => low(text).includes(w))) { if (add("function", `${/^helper\d/.test(title(fn)) ? "Somewhere in the code" : title(fn)}:\n${text}`, fn)) written.add(fn); }
  }
  // In a small file, also what no handler above leads to: methods of a class, for one.
  if (small) for (const fn of functions) if (!written.has(fn) && !covered.has(fn) && !used.has(fn) && !/^helper\d/.test(title(fn)) && ![...ancestors(fn)].some((a) => written.has(a))) {
    const text = lines(steps(fn, [fn]));
    if (text && add("function", `${title(fn)}(${fn.params.map((x) => x.name ?? "…").join(", ")}):\n${text}`, fn)) written.add(fn);
  }
  // A function that a fact names is explained right under it.
  for (const fn of used) {
    if (Date.now() > stop) break;
    const name = `${title(fn)}(`, fact = !written.has(fn) && !lookup(fn) && facts.find((f) => f.text.includes(name));
    const text = fact && lines(steps(fn, [fn]), !small && fn.end - fn.start > 600);
    if (text) { written.add(fn); fact.text += `\n${name}${fn.params.map((p) => p.name ?? "…").join(", ")}):\n${text}`; }
  }
  // What a handler already says isn't told again on its own.
  return facts.filter((f) => !/^(table|message)$/.test(f.kind) || !facts.some((g) => g !== f && /action|load|function/.test(g.kind) && g.text.includes(f.text)));
}
