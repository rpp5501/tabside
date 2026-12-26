/**
 * Turns a page's JavaScript, minified or not, into short facts for the AI: what each button checks and does, what happens when
 * the page loads, the tables the code holds and the messages it can show. The code itself is never part of the result, except
 * for a condition or formula written out with names replaced by what they stand for.
 * A button is followed from the page to its code: by the source of the function the page keeps on it, or by the id, class or
 * attribute that the code finds it with.
 * shortcut: one file at a time, and only names that are set once are looked through; a handler that leaves none of these traces isn't found.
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
export const INSPECT_SECRET = "csrf|xsrf|token|nonce|secret|passw|credential|signature|api[-_]?key|access[-_]?key|cookies?$|session[-_]?(id|key)|cvv|cvc|card.?num|(^|[-_])(auth|authorization|sig|sid|jwt|otp|pin|ssn)$";
const SECRET = new RegExp(INSPECT_SECRET, "i");
/** The value, or "[hidden]" for one word of 6 characters or more under such a name. A sentence, like a password rule, stays. */
const kept = (name, v) => typeof v === "string" && /^((bearer|basic|token) )?\S{6,}$/i.test(v) && SECRET.test(name ?? "") ? "[hidden]" : v;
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
 * `buttons`: what the page knows of the buttons asked about, from `buttonsInPage` in tools.js; `src`: the script's address; `stop`: the time after which it returns what it has.
 * Returns [{ kind: "action" | "shown" | "load" | "function" | "table" | "message", text, hit, button }], or null when the script can't be parsed;
 * `button` is the button's place in `buttons`.
 */
export function scriptFacts(source, { words = [], labels = {}, buttons = [], src = "", stop = Date.now() + 1000 } = {}) {
  let program;
  try { program = parse(source, { ecmaVersion: "latest", sourceType: "module", allowReturnOutsideFunction: true, allowHashBang: true }); }
  catch { try { program = parse(source, { ecmaVersion: "latest", sourceType: "script", allowReturnOutsideFunction: true }); } catch { return null; } }

  // Which name means what, scope by scope.
  const scopes = new Map([[program, new Map()]]), writes = [];
  const scopeOf = (node, functionOnly) => { for (let n = node; n; n = n.parent) if (scopes.has(n) && (!functionOnly || n === program || isFunction(n))) return scopes.get(n); };
  const declare = (pattern, init, scope, given) => { // given: the name it has where it comes from, as in { onSave: a }
    if (!pattern) return;
    if (pattern.type === "Identifier") scope.set(pattern.name, { name: pattern.name, given, init: scope.get(pattern.name)?.init ?? init, writes: scope.get(pattern.name)?.init && init ? 1 : 0 });
    else if (pattern.type === "AssignmentPattern") declare(pattern.left, undefined, scope, given);
    else if (pattern.type === "RestElement") declare(pattern.argument, undefined, scope);
    else if (pattern.type === "ObjectPattern") for (const p of pattern.properties) declare(p.value ?? p.argument, init && p.key && !p.computed && p.value.type === "Identifier" ? { type: "MemberExpression", object: init, property: p.key, computed: false, parent: init.parent } : undefined, scope, p.key && keyOf(p));
    else if (pattern.type === "ArrayPattern") for (const p of pattern.elements) declare(p, undefined, scope);
  };
  const functions = [], states = [], props = [], calls = [], drawn = [], methods = new Map(), fromPage = new Set(); // methods: name -> function, from classes and Vue's `methods`
  const addMethod = (name, fn) => methods.set(name, [...(methods.get(name) ?? []), fn]);
  /** Of the methods with this name, the last one written before the place that names it: a component's methods come before its drawing. */
  const method = (name, at) => { const all = methods.get(name); return all?.findLast((f) => f.start < at) ?? all?.[0]; };
  const walk = (node, parent) => {
    node.parent = parent;
    if (node.type === "CallExpression" && node.callee.type === "SequenceExpression") node.callee = node.callee.expressions.at(-1); // (0, react.useState)()
    if (node.type === "VariableDeclarator" && node.id.type === "ArrayPattern" && node.init?.type === "CallExpression") states.push(node);
    if (node.type === "ObjectExpression") props.push(node);
    if (/^(Call|New)Expression$/.test(node.type)) calls.push(node);
    if (node.type === "TemplateLiteral") node.quasis.forEach((q, i) => { // Lit: html`<button @click=${this.save}>Save</button>`
      const event = /[@.]?on([a-z]+)=["']?$|@([a-z]+)=["']?$/.exec(q.value.raw);
      if (event && node.expressions[i]) drawn.push({ event: event[1] ?? event[2], handler: node.expressions[i], name: /^[^>]*>\s*([^<]*)/.exec(node.quasis.slice(i + 1).map((x) => x.value.raw).join("…"))?.[1].trim() });
    });
    if (node.type === "MethodDefinition" && node.kind === "method" && !node.computed) addMethod(node.key.name, node.value);
    if (node.type === "Property" && node.value.type === "ObjectExpression" && /^(methods|computed)$/.test(keyOf(node))) for (const m of node.value.properties) if (isFunction(m.value)) { addMethod(keyOf(m), m.value); fromPage.add(m.value); }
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
  /** The function called `name` of the class or object around a node. */
  const member = (node, name) => {
    for (let n = node.parent; n; n = n.parent) {
      const own = (n.type === "ClassBody" ? n.body : n.type === "ObjectExpression" ? n.properties : []).find((m) => m.key && keyOf(m) === name && isFunction(m.value));
      if (own) return own.value;
    }
  };
  /** The switch that steps through an async function made for older browsers: switch (e.prev = e.next) or switch (a.label). */
  const machines = new Map();
  const machine = (fn) => {
    if (!isFunction(fn) || !fn.params[0]?.name || fn.body.type !== "BlockStatement") return;
    if (!machines.has(fn)) { const s = fn.body.body.map((s) => (/^(For|While)Statement$/.test(s.type) ? s.body.body?.[0] ?? s.body : s)).find((s) => s.type === "SwitchStatement"), d = s?.discriminant; machines.set(fn, d && ((d.type === "AssignmentExpression" && propOf(d.left) === "prev") || propOf(d) === "label") && (d.left ?? d).object.name === fn.params[0].name ? s : undefined); }
    return machines.get(fn);
  };
  const functionOf = (node) => {
    if (node?.type === "LogicalExpression") return functionOf(node.right); // Vue keeps handlers: cache[0] || (cache[0] = …)
    if (node?.type === "AssignmentExpression") return functionOf(node.right);
    if (node?.type === "MemberExpression" && (node.object.type === "ThisExpression" || (node.object.type === "Identifier" && (find(node.object.name, node)?.param === 0 || find(node.object.name, node)?.init?.type === "ThisExpression")))) return member(node, propOf(node)) ?? method(propOf(node), node.start);
    if (node?.type === "MemberExpression" && node.object.type === "Identifier" && find(node.object.name, node)?.param !== undefined && propOf(node)?.length > 3) { const drawing = scopes.get([...ancestors(node)].find((n) => isFunction(n) && scopes.get(n)?.get(node.object.name)?.param > 1)) ? 1 : 0, all = methods.get(propOf(node)) ?? []; return all.length === 1 || drawing ? method(propOf(node), node.start) : undefined; } // Angular: ctx.save(); Vue: function render(ctx, cache, props, setup, data, options) { … options.save }
    if (node?.type === "CallExpression" && propOf(node.callee) === "bind") return functionOf(node.callee.object);
    if (node?.type === "CallExpression") { // async code made for older browsers: later(regenerator().mark(function () { … })), and functions that return one
      const last = node.arguments.at(-1), maker = isFunction(node.callee) ? node.callee : undefined;
      if (last?.generator || (propOf(node.callee) === "mark" && isFunction(node.arguments[0]))) return isFunction(node.arguments[0]) ? node.arguments[0] : last;
      if (propOf(node.arguments[0]?.callee) === "mark") return functionOf(node.arguments[0]);
      const back = maker?.body.body?.findLast((s) => s.type === "ReturnStatement")?.argument;
      return isFunction(back) ? back : undefined;
    }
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
    for (const { id, init } of states) if (id.elements[0]?.type === "Identifier") {
      const own = (propOf(init.callee) ?? init.callee.name) === "useState", value = bound(id.elements[0]), set = bound(id.elements[1]);
      if (!value || (!own && (!set || id.elements.length !== 2 || functionOf(init.callee)))) continue;
      const first = own ? fixed(init.arguments[0]) : NOTHING, name = fields.get(value) ?? (first !== NOTHING && typeof first !== "object" ? `${value.name} (at first ${JSON.stringify(first)})` : value.name);
      if (own) names.set(value, name);
      const plain = name.replace(/ \(at first.*| is ticked$/, "");
      if (set) setters.set(set, !own ? `changes ${plain}:` : shown.has(value) && !fields.has(value) ? "the page shows" : `${plain} becomes`); // [open, setOpen] = useStored("menu")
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
    if (name === "find" && element(node.callee.object)) { const v = text(); if (typeof v === "string") return `${element(node.callee.object)} ${v}`; }
    if (name === undefined || /^(\$|jQuery)$/.test(node.callee.name ?? "")) { const v = fixed(node.arguments[0]) === NOTHING && !/^(\$|jQuery)$/.test(node.callee.name ?? "") ? undefined : text(); return typeof v === "string" && v.length < 100 && !v.startsWith("<") && (/^[#.][a-z][\w-]*/i.test(v) || (/^(\$|jQuery)$/.test(node.callee.name ?? "") && !functionOf(node.callee))) ? v : undefined; } // also a bundled jQuery under another name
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
        return node.name.length < 3 && b.given ? b.given : node.name;
      }
      case "MemberExpression": {
        if (propOf(node) === "sent" && machine([...ancestors(node)].find(isFunction))) return "the answer";
        const p = propOf(node), o = node.object;
        if (p === undefined) { const t = show(o); return `${/ /.test(t) ? `{${t}}` : t || "the list"} for ${show(node.property)}`; }
        if (/^(target|currentTarget)$/.test(p)) return "it";
        const module = (n) => n?.type === "CallExpression" && n.arguments.length === 1 && typeof n.arguments[0].value === "number" && (n.callee.name ?? propOf(n.callee) ?? "").length < 3;
        if (module(o) || module(bound(o)?.init)) return p; // e.i(1234).useRef: the number of a bundled file says nothing
        if (p === "current" && /\buseRef\(/.test(show(o))) return "a part of the page";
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
  const nameOf = (fn) => fn.id?.name ?? fn.parent?.id?.name ?? (/^(Property|MethodDefinition|PropertyDefinition)$/.test(fn.parent?.type) ? keyOf(fn.parent) : fn.parent?.type === "AssignmentExpression" ? propOf(fn.parent.left) ?? fn.parent.left.name : undefined);
  const title = (fn) => {
    const name = nameOf(fn);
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
      within(target, args, () => { for (const s of steps(target, [...stack, target])) if (!/^gives /.test(s.what)) add([...when, ...s.when], s.what); else if (result && !VAGUE.test(s.what)) add([...when, ...s.when], s.what.replace("gives", "the result is")); });
    };
    const block = (list, when) => { for (const s of list) when = statement(s, when) ?? when; };
    const statement = (s, when) => {
      if (!s || isFunction(s)) return;
      switch (s.type) {
        case "BlockStatement": block(s.body, when); return;
        case "ExpressionStatement": expression(s.expression, when); return;
        case "ReturnStatement": {
          if (s.argument?.type === "ArrayExpression" && machine(fn)) { effects(s.argument.elements[1], when); return; } // return [4, fetch("/save")]: TypeScript's await
          const list = s.argument?.type === "SequenceExpression" ? s.argument.expressions : s.argument ? [s.argument] : [];
          for (const e of list.slice(0, -1)) expression(e, when);
          if (ofMachine(list.at(-1)?.callee)) { expression(list.at(-1), when); return; }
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
        case "SwitchStatement": if (machine(fn) === s) { for (const c of s.cases) block(c.consequent, /\.catch\(\d+\)/.test(source.slice(c.start, c.end)) ? [...when, "on an error"] : when); return; }
          for (const c of s.cases) block(c.consequent, [...when, c.test ? `${show(s.discriminant)} = ${show(c.test)}` : "none of these cases"]); return;
        case "ForOfStatement": case "ForInStatement": statement(s.body, [...when, `for each of ${show(s.right)}`]); return;
        case "ForStatement": case "WhileStatement": case "DoWhileStatement": statement(s.body, s.body === machine(fn) ? when : [...when, "repeatedly"]); return;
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
    const ofMachine = (n) => n?.type === "MemberExpression" && n.object.type === "Identifier" && machine(fn) && n.object.name === fn.params[0]?.name;
    const assignment = (e, when) => {
      if (ofMachine(e.left)) return void effects(e.right, when);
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
      if (ofMachine(callee)) { if (args[1]) effects(args[1], when); return; }
      if (p === "wrap" && machine(args[0])) return run(args[0], when, [], value);
      if (/^(call|apply)$/.test(p ?? "") && functionOf(o)) return run(o, when, p === "call" ? args.slice(1) : [], value);
      if (args.at(-1)?.generator || machine(args.at(-1))) return run(args.at(-1), when, [], value); // __awaiter(this, void 0, void 0, function* () { … })
      if (isFunction(callee)) return run(callee, when, args, value); // (() => { … })()
      const maker = callee.type === "CallExpression" && functionOf(callee.callee), made = maker && (maker.expression ? maker.body : maker.body.body.findLast((s) => s.type === "ReturnStatement")?.argument);
      if (functionOf(made)) return within(maker, callee.arguments, () => run(made, when, args, value)); // close("all")()
      if (callee.type === "CallExpression" && functionOf(callee)) return run(callee, when, args, value); // later(regenerator().mark(…))()
      if (/^(then|catch|finally|done|fail|always)$/.test(p ?? "") && (functionOf(args[0]) || functionOf(args[1]))) {
        expression(o, when, o.type !== "CallExpression" || !!functionOf(o.callee)); // navigator.clipboard.writeText(…).then(…)
        const good = functionOf(args[0]), bad = /^(catch|fail)$/.test(p) ? good : functionOf(args[1]);
        if (!/^(catch|fail)$/.test(p) && good) run(good, [...when, "it answers"], ["answer"]);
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
      if (p === "ajax" && args.at(-1)?.type === "ObjectExpression") {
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
      if (/^\$?emit$/.test(p ?? "") && typeof fixed(args[0]) === "string") return add(when, `tells the parts around it "${fixed(args[0])}"${args[1] ? `: ${args.slice(1).map(show).join(", ")}` : ""}`); // Vue
      const setter = setters.get(bound(callee));
      if (setter) return add(when, `${setter} ${show(args[0])}`);
      const fn = functionOf(callee);
      if (fn) { if (value && fn.expression && !/Call|Assignment/.test(fn.body.type)) return; if (value) { used.add(fn); return; }
        const before = out.length;
        run(callee, when, args);
        // A library's own machinery, such as Svelte's set(state, "Saved"): what it is given says more than how it works.
        if (out.length === before || out.slice(before).some((s) => INNER.test([...s.when, s.what].join(" ")))) { out.length = before; const text = args.filter((a) => !isFunction(a)).map(show).filter((t) => t.length > 5 && !/^helper\d|^\w+\.\w+$/.test(t)).join(", "); if (text) add(when, `hands ${cut(text, 100)} to other code`); }
        return;
      }
      expression(o, when, true);
      for (const a of args) if (!isFunction(a)) expression(a, when, true);
      if (!value && name) { // code that this file doesn't have
        const b = find(name, callee), full = name.length > 2 ? name : b?.given ?? propOf(b?.init?.expression ?? b?.init), text = args.filter((a) => !isFunction(a)).map(show).join(", ");
        if (full?.length > 2) add(when, `calls ${full}(${cut(text, 100)})`);
        else if (text.length > 5 && text !== "answer") add(when, `hands ${cut(text, 100)} to other code`);
      }
      if (!value && p && (p.length > 3 || args.some((a) => /^"\S+ \S/.test(show(a)))) && !/^(push|concat|call|apply|bind|slice|join|keys|assign|create|json|text|toString|preventDefault|define\w*|log|warn|error|info|debug)$/.test(p)) add(when, `calls ${cut(show(e), 120)}`);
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
  const EVENT = /^(click|dblclick|submit|change|input|key(down|up|press)|mousedown|pointerdown|tap|toggle|select)$/;
  /** { event, target, handler } when a call ties a function to an event, whatever the library calls it: on(el, "click", fn), el.on("click", ".save", fn), listener("click", fn). */
  const tie = (node) => {
    if (node.type === "AssignmentExpression") { const event = /^(?:on|\$\$)([a-z]+)$/.exec(propOf(node.left) ?? "")?.[1]; return event && EVENT.test(event) ? { event, target: node.left.object, handler: node.right } : undefined; }
    const args = node.arguments ?? [], word = (a) => { const v = /Literal|Identifier/.test(a?.type) ? fixed(a) : undefined; return typeof v === "string" ? v : undefined; }, at = args.slice(0, 3).findIndex((a) => EVENT.test(word(a)?.split(/[ .]/)[0]));
    const quick = /^(click|submit|change)$/.exec(propOf(node.callee) ?? "")?.[0];
    if (at < 0) return quick && functionOf(args[0]) ? { event: quick, target: node.callee.object, handler: args[0] } : undefined;
    const handler = args.slice(at + 1).find((a) => functionOf(a));
    if (!handler) return;
    const inner = args.slice(at + 1).find((a) => word(a));
    return { event: word(args[at]).split(/[ .]/)[0], target: inner ?? (at > 0 ? args[0] : node.callee.object), handler };
  };
  /** The expressions a value may come from: what a name was set to, the list a loop goes through, what callers hand over. */
  const origins = (node, seen = new Set()) => {
    if (!node || seen.size > 40 || seen.has(node)) return seen;
    seen.add(node);
    const from = (fn, i) => {
      const maker = fn.parent?.kind === "constructor" ? fn.parent.parent.parent : fn;
      if (fn.parent?.type === "CallExpression" && fn.parent.arguments.includes(fn)) origins(fn.parent.callee.object ?? fn.parent.arguments[0], seen); // list.forEach((el) => …)
      for (const c of callers().get(maker) ?? []) origins(c.arguments[i], seen);
    };
    if (node.type === "Identifier") {
      const b = find(node.name, node);
      if (b?.init) origins(b.init, seen);
      else if (b?.writes) for (const w of writes.filter((w) => w.left?.type === "Identifier" && w.left.name === node.name && find(w.left.name, w) === b).slice(0, 3)) origins(w.right, seen); // (t = document.querySelector(".open")) && t.addEventListener(…)
      if (b?.param !== undefined) { const fn = [...ancestors(node)].find((n) => isFunction(n) && scopes.get(n)?.get(node.name) === b); if (fn) from(fn, b.param); }
      const loop = [...ancestors(node)].find((n) => n.type === "ForOfStatement" && n.left.declarations?.[0].id.name === node.name);
      if (loop) origins(loop.right, seen);
    } else if (node.type === "MemberExpression" && node.object.type === "ThisExpression") {
      const body = [...ancestors(node)].find((n) => n.type === "ClassBody" || n.type === "ObjectExpression");
      for (const w of writes) if (w.left?.type === "MemberExpression" && w.left.object.type === "ThisExpression" && propOf(w.left) === propOf(node) && w.start > body?.start && w.end < body.end) origins(w.right, seen);
      if (body?.type === "ObjectExpression") seen.add(body); // hooks: { Copy: { mounted() { this.el… } } }
    } else if (node.type === "MemberExpression") origins(node.object, seen);
    else if (/^(Conditional|Logical|Chain|Assignment)Expression$/.test(node.type)) for (const x of [node.consequent, node.alternate, node.operator === "=" ? undefined : node.left, node.right, node.expression]) origins(x, seen); // box == null ? undefined : box.querySelector("button")
    else if (node.type === "ArrayExpression") for (const x of node.elements) origins(x?.argument ?? x, seen);
    else if (node.type === "CallExpression" && /^(from|slice|call|filter|toArray|concat)$/.test(propOf(node.callee) ?? "")) { origins(node.callee.object, seen); origins(node.arguments[0], seen); } // Array.from(buttons)
    return seen;
  };
  let calledBy;
  const callers = () => {
    if (!calledBy) { calledBy = new Map(); for (const c of calls) { const b = bound(c.callee), to = isFunction(b?.init) || /^Class/.test(b?.init?.type) ? b.init : undefined; if (to) calledBy.set(to, [...(calledBy.get(to) ?? []), c]); } }
    return calledBy;
  };
  const token = (key) => new RegExp(`(?<![\\w-])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);
  /** How closely a selector fits a button: 0 its id, 1 a class or attribute, 3 and up something around it; undefined when it doesn't, or when it fits any button. */
  const fit = (selector, path) => {
    const one = (part, e) => {
      const plain = part.replace(/::?[\w-]+(\([^)]*\))?/g, ""), tag = /^[a-z][\w-]*/i.exec(plain)?.[0], names = [...plain.replace(/\[[^\]]*\]/g, "").matchAll(/([#.])((?:[\w-]|\\.)+)/g)], attributes = [...plain.matchAll(/\[\s*([\w-]+)\s*(?:([~|^$*]?)=\s*["']?([^"'\]]*)["']?\s*i?)?\]/g)];
      if (!names.length && !attributes.length) return tag && low(tag) === e.tag ? 2 : undefined;
      if (tag && low(tag) !== e.tag) return;
      if (!names.every(([, kind, name]) => (name = name.replace(/\\/g, ""), kind === "#" ? e.id === name : e.classes.includes(name)))) return;
      if (!attributes.every(([, name, how, value]) => { const v = e.attributes[name]; return v !== undefined && (value === undefined || { "": v === value, "^": v.startsWith(value), $: v.endsWith(value), "*": v.includes(value), "~": v.split(" ").includes(value), "|": v.split("-")[0] === value }[how]); })) return;
      return names.some(([, kind]) => kind === "#") ? 0 : names.length || attributes.some(([, name, , value]) => value !== undefined ? !/^(type|role|tabindex)$/.test(name) : /-/.test(name)) ? 1 : 2; // [href] and [type="button"] fit too many
    };
    const ranks = selector.split(/,(?![^[(]*[\])])/).map((whole) => {
      const parts = whole.trim().split(/\s*[>+~]\s*|\s+(?![^[]*\])/).filter(Boolean);
      for (let at = 0; at < path.length; at++) {
        const last = one(parts.at(-1), path[at]);
        if (last === undefined) continue;
        let from = at + 1, named = last < 2;
        const all = parts.slice(0, -1).toReversed().every((p) => { while (from < path.length) { const r = one(p, path[from++]); if (r !== undefined) { named ||= r < 2; return true; } } });
        if (all && named) return at ? 2 + at : last;
      }
    });
    return Math.min(...ranks.map((r) => r ?? 99));
  };
  /** The handlers of one button: function -> { event, rank }, the lowest rank being the closest match. */
  const handlersOf = ({ handlers, keys, actions, name = "", path = [] }) => {
    const found = new Map(), take = (event, fn, rank) => { if (fn && !(found.get(fn)?.rank <= rank)) found.set(fn, { event, rank }); };
    // The page has the function itself: the same text is in this file.
    for (const { type, src } of handlers) {
      const at = source.indexOf(src), end = at + src.length;
      if (at >= 0 && source.indexOf(src, at + 1) < 0) take(type, functions.find((f) => f.end === end && f.start >= at), -1);
    }
    // data-action="clipboard#copy": a method, of the class that knows most of the button's other names
    for (const { event, owner, method, near } of actions) {
      const plain = (t) => low(t).replace(/[-_]/g, "");
      const registered = (body) => calls.some((c) => c.arguments[0] && fixed(c.arguments[0]) === owner && c.arguments.some((a) => a === body || (body.id && bound(a)?.init === body) || bound(a)?.init === body)); // register("shop", class { … })
      const score = (fn) => { const body = [...ancestors(fn)].find((n) => /^Class(D|E)/.test(n.type)), text = body && source.slice(body.start, body.end); return !owner ? 1 : !text ? 0 : near.filter((k) => token(k).test(text)).length + (plain(src).includes(plain(owner)) ? 3 : 0) + (registered(body) ? 4 : 0); };
      const called = functions.filter((f) => nameOf(f) === method).map((f) => [score(f), f]).filter(([n]) => n).sort((a, b) => b[0] - a[0]);
      if (called.length && (owner || called.length < 3)) for (const [n, f] of owner ? called.slice(0, 1) : called) take(event, f, owner ? -1 / n : 1);
    }
    for (const fn of found.keys()) if (!says(fn)) found.delete(fn);
    if (found.size) return found;
    const literals = (n) => { const v = n && /Literal/.test(n.type) ? fixed(n) : undefined; return typeof v === "string" && v.length < 300 ? [v] : n?.arguments ? n.arguments.flatMap(literals) : []; };
    const lookedUp = (n) => {
      const how = n.type === "CallExpression" ? propOf(n.callee) : "", own = literals(n).map((v) => (how === "getElementById" ? `#${v}` : how === "getElementsByClassName" ? `.${v}` : v));
      const around = /^(querySelector(All)?|find|getElementsBy\w+)$/.test(how ?? "") && own.length === 1 && !/[#.[]/.test(own[0]) ? [...origins(n.callee.object)].filter((x) => x.type === "CallExpression" && x !== n).flatMap(lookedUp) : []; // box.querySelector("button"), box being ".notice"
      return around.length ? around.map((a) => `${a} ${own[0]}`) : own;
    };
    /** Whether the code makes this element itself, with this text: 1 when the text is there in full, 1.9 when only a part of it is. */
    const label = low(/"(.*)"/.exec(name)?.[1] ?? "");
    const made = (from) => {
      const maker = from.find((n) => n.type === "CallExpression" && propOf(n.callee) === "createElement" && literals(n)[0]?.toLowerCase() === path[0]?.tag), fn = maker && [...ancestors(maker)].find(isFunction);
      if (!fn || fn.end - fn.start > 3000) return 99;
      const values = [...calls.filter((c) => /^(createTextNode|append)$/.test(propOf(c.callee) ?? "")).map((c) => [c, c.arguments[0]]), ...writes.filter((w) => /^(textContent|innerText|innerHTML|value)$/.test(propOf(w.left) ?? "")).map((w) => [w, w.right])].filter(([n, v]) => v && n.start > fn.start && n.end < fn.end).map(([, v]) => v);
      const whole = values.flatMap((v) => [...origins(v)].flatMap(literals)).map((v) => low(v.replace(/<[^>]*>/g, "").trim())).filter(Boolean);
      if (whole.length) return whole.includes(label) ? 1 : 99;
      const parts = values.filter((v) => /Binary|Template/.test(v.type)).map((v) => [...source.slice(v.start, v.end).matchAll(/["'`}]([^"'`$]*)/g)].flatMap(([, t]) => t.replace(/<[^>]*>/g, " ").match(/[a-z]{3,}/gi) ?? []));
      return parts.length && parts.every((p) => p.every((w) => label.includes(low(w)))) && (parts.flat().length || /^\d+$/.test(label)) ? 1.9 : 99;
    };
    for (const t of ties()) {
      if (Date.now() > stop) break;
      const fn = functionOf(t.handler), from = [...origins(t.target)];
      const selectors = from.flatMap(lookedUp);
      let rank = Math.min(99, ...selectors.map((v) => fit(v, path)));
      if (rank > 2 && t.event === "dblclick") continue;
      if (rank > 6) rank = made(from);
      if (!selectors.length && !from.some((n) => n.type === "ThisExpression")) for (const c of inside(fn)) if (/^(closest|matches|is)$/.test(propOf(c.callee) ?? "")) rank = Math.min(rank, ...literals(c.arguments[0]).map((v) => fit(v, path) + 0.5)); // one handler for many buttons, on the page or a part of it
      // hooks: { Copy: { mounted() { this.el… } } }, or an element found by a name in its data
      const named = (k) => (n) => n.type === "ObjectExpression" ? (n.parent?.type === "Property" && keyOf(n.parent) === k) || props.some((o) => o.properties.some((x) => x.type === "Property" && keyOf(x) === k && bound(x.value)?.init === n)) : n.type === "MemberExpression" && token(k).test(source.slice(n.start, n.end).slice(0, 300));
      if (rank > 1 && keys.some((k) => from.some(named(k)))) rank = 1;
      if (rank < 7) take(t.event, fn, rank);
    }
    // React or Vue code that draws an element with this id, class or data: h("button", { "data-testid": "save", onClick: save })
    const [el] = path;
    for (const { o, event, handler } of el ? bags() : []) {
      let rank = 99;
      const look = (bag) => { for (const x of bag.properties) {
        const name = x.type === "Property" ? keyOf(x) : undefined, v = name && (/^(class|className|staticClass)$/.test(name) ? literals(x.value.type === "CallExpression" && x.value.arguments[0]?.type === "ArrayExpression" ? { arguments: x.value.arguments[0].elements.filter(Boolean) } : x.value).join(" ") : /Literal/.test(x.value.type) ? fixed(x.value) : undefined);
        if (/^(attrs|domProps)$/.test(name) && x.value.type === "ObjectExpression") look(x.value);
        else if (typeof v !== "string" || v.length < 3) continue;
        else if (name === "id") rank = v === el.id ? 0 : NaN;
        else if (/^data-/.test(name) && el.attributes[name] !== undefined) rank = v === el.attributes[name] ? Math.min(rank, 1) : NaN;
        else if (/^(class|className|staticClass)$/.test(name)) { const list = v.split(/\s+/).filter(Boolean); if (list.every((c) => el.classes.includes(c)) && list.some((c) => keys.includes(c))) rank = Math.min(rank, 1.5); }
      } };
      look(o);
      if (rank < 7) take(event, functionOf(handler), rank);
    }
    const best = Math.min(...[...found.values()].map((f) => f.rank)), close = [...found].filter(([, f]) => f.rank === best), main = close.filter(([, f]) => !/^(key|mousedown|pointerdown)/.test(f.event));
    return new Map((main.length ? main : close).slice(0, 4));
  };
  const inside = (fn) => fn.end - fn.start < 8000 ? calls.filter((c) => c.start >= fn.start && c.end <= fn.end) : [];
  const saying = new Map();
  /** What a handler does, or "" when it only hands the event on. */
  const says = (fn) => { if (!saying.has(fn)) { work = 0; const done = steps(fn, [fn]); saying.set(fn, done.every((s) => VAGUE.test(s.what)) ? "" : lines(done)); } return saying.get(fn); };
  const INNER = / & \d{2,}\b| & \d+\) [=≠]|new Error\("https:/; // bit flags and links to a library's own errors
  // Steps that only hand the event on, as a library's own wrapper does: they say nothing.
  const VAGUE = /^(gives (?!.{3,}\()|(gives|calls|runs) (not )?\W*[\w$]{0,2}\W*\(|.*\.(current|apply|call|_?trigger\w*)\(|tells the parts around it "(click|change|input|press|submit)"|\w+\._\w+ = )/;
  let tied, drawnWith;
  const bags = () => drawnWith ??= props.flatMap((o) => o.properties.flatMap((x) => {
    const name = x.type === "Property" ? keyOf(x) : undefined, event = /^on([A-Z]?[a-z]+)$/.exec(name ?? "")?.[1].toLowerCase();
    if (name === "on" && x.value.type === "ObjectExpression") return x.value.properties.filter((y) => EVENT.test(y.key && keyOf(y)) && functionOf(y.value)).map((y) => ({ o, event: keyOf(y), handler: y.value }));
    return EVENT.test(event ?? "") && functionOf(x.value) ? [{ o, event, handler: x.value }] : [];
  }));
  const ties = () => tied ??= [...[...calls, ...writes].map(tie),
    // Backbone: events: { "click .save": "save" }
    ...props.flatMap((o) => o.properties.map((x) => { const [, event, selector] = /^(click|submit|change|input) (.+)$/.exec(x.key?.value ?? "") ?? []; const name = event && fixed(x.value); return event && { event, target: { type: "CallExpression", callee: x.key, arguments: [{ type: "Literal", value: selector, raw: selector }] }, handler: typeof name === "string" ? member(o, name) : x.value }; })),
  ].filter((t) => t && functionOf(t.handler));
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
      const handler = node.properties.find((x) => x.type === "Property" && (/^on[A-Z]/.test(keyOf(x) ?? "") || EVENT.test(/^on(\w+)$/.exec(keyOf(x) ?? "")?.[1] ?? "")) && functionOf(x.value));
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
  // Angular: listener("click", () => ctx.save()), text(3, "Save")
  for (const c of calls) if (EVENT.test(c.arguments[0]?.value ?? "") && functionOf(c.arguments[1])) { const name = /^[\s,;)]*[\w$.]*\(\d+,\s*["'`]([^"'`]{2,60})/.exec(source.slice(c.end, c.end + 200))?.[1]; if (name) drawn.push({ event: c.arguments[0].value, handler: c.arguments[1], name }); }
  for (const { event, handler, name } of drawn) onEvent(event, name ? `"${cut(name.replace(/\s+/g, " "), 60)}"` : "an unnamed part", handler, handler);
  buttons.forEach((b, i) => {
    for (const [fn, { event, rank }] of handlersOf(b)) {
      work = 0;
      const text = says(fn);
      if (!text) continue;
      written.add(fn);
      facts.push({ kind: "action", text: `On ${event} of ${rank > 2 ? "the part of the page around " : ""}${b.name}:\n${text}`, hit: 100, button: i, rank });
    }
  });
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
    if (text && !INNER.test(text) && !(fact.button !== undefined && /^helper/.test(name) && !DOES.test(text) && !/^- gives [^{\n]*[<>≤≥=×/+-][^{\n]*$/.test(text))) { written.add(fn); fact.text += `\n${name}${fn.params.map((p) => p.name ?? "…").join(", ")}):\n${text}`; }
  }
  // What a handler already says isn't told again on its own.
  return facts.filter((f) => !/^(table|message)$/.test(f.kind) || !facts.some((g) => g !== f && /action|load|function/.test(g.kind) && g.text.includes(f.text)));
}
