import { test } from "node:test";
import assert from "node:assert/strict";
import { narrow, scriptFacts, tableText } from "../script-facts.js";

const facts = (code, options) => scriptFacts(code, options).map((f) => f.text).join("\n");
const has = (text, ...parts) => { for (const p of parts) assert.ok(text.includes(p), `${p} in:\n${text}`); };

test("a minified handler becomes what the button checks and does", () => {
  has(facts(`(()=>{const e=t=>document.getElementById(t);e("place").onclick=()=>{if(!e("terms").checked||e("zip").value.length!==5)return;/^(995|996)/.test(e("zip").value)&&e("express").checked||(location.href="/done")}})();`, { labels: { place: 'button "Place order"' } }),
    'On click of #place (button "Place order")', "#terms is ticked", "length of #zip = 5", "#zip doesn't match /^(995|996)/ or #express is not ticked", 'goes to "/done"');
});

test("tables, formulas, dates and requests are written out, code isn't", () => {
  const text = facts(`const a={slate:142,tile:96},g=t=>document.querySelector(t);g("#go").addEventListener("click",()=>{let u=g("#area").value*a[g("#kind").value];g("#floors").value>1&&(u+=780),g("#out").textContent="$"+Math.max(2400,u)});
    const end=Date.UTC(2027,0,18,17,30);setInterval(()=>{g("#left").textContent=Math.floor((end-Date.now())/864e5)},1e3);fetch("/api/members?team=41").then(r=>r.json()).catch(()=>{});`);
  has(text, "{slate 142, tile 96} for #kind", "only if #floors > 1", "goes up by 780", "max(2400", "2027-01-18T17:30:00Z", "every 1 s", "sends GET /api/members?team=41", "it fails:\n  - nothing is shown");
  assert.ok(!/=>|function|addEventListener|querySelector/.test(text), text);
});

test("React: fields are named by their label, and a drawn total brings its formula", () => {
  const text = facts(`var R={},J={};const rooms=[{id:"birch",seats:6,rate:24},{id:"cedar",seats:12,rate:41}];function p(r,h){let t=r.rate*h;return h>=3&&(t*=.85),Math.max(35,t)}
    function App(){const[a,b]=(0,R.useState)("birch"),[c,d]=(0,R.useState)(8),[e,f]=(0,R.useState)(2),[n,s]=(0,R.useState)(""),r=rooms.find(x=>x.id===a),t=(0,R.useMemo)(()=>p(r,e),[r,e]);
    return(0,J.jsxs)("main",{children:[(0,J.jsxs)("label",{children:["Room ",(0,J.jsx)("select",{value:a,onChange:x=>b(x.target.value)})]}),(0,J.jsxs)("label",{children:["People ",(0,J.jsx)("input",{value:c,onChange:x=>d(+x.target.value)})]}),(0,J.jsxs)("label",{children:["Hours ",(0,J.jsx)("input",{value:e})]}),
    (0,J.jsxs)("p",{children:["Total $",t.toFixed(2)]}),(0,J.jsx)("button",{disabled:c>r.seats,onClick:()=>s("Booked"),children:"Book room"}),(0,J.jsx)("p",{children:n})]})}`);
  has(text, 'On click of "Book room" (greyed out when "People" > the row with id = "Room"', 'the page shows "Booked"', "The page shows: Total $", "is multiplied by 0.85", "gives max(35", "cedar | 12 | 41");
});

test("Vue and class methods are found through the button that names them", () => {
  has(facts(`export default{methods:{redeem(){/^FJ-\\d{5}$/.test(this.code)&&(this.message="20% off")}},render(e,c){return h("button",{onClick:c[0]||(c[0]=(...n)=>e.redeem&&e.redeem(...n))},"Redeem")}}`),
    'On click of "Redeem":', "matches /^FJ-\\d{5}$/", '"20% off"');
  has(facts(`class A{constructor(r){r.querySelector("#ret").addEventListener("change",e=>this.late(e.target.value))}late(v){document.querySelector("#fee").textContent=v<18?"":"Late fee"}buy(){navigator.sendBeacon("https://ads.test/lead",JSON.stringify({a:1,b:2}))}}`),
    "On change of #ret:", "#fee shows", "buy():", "sends POST https://ads.test/lead with a 1, b 2");
});

test("a large file gives only the parts about the words, and hard code can't stall it", () => {
  const filler = `function lib(){return "x"}\n`.repeat(3000), code = `${filler}go.onclick=()=>{document.querySelector("#a").textContent="Coupon added"};stop.onclick=()=>{document.querySelector("#b").textContent="Stopped"};`;
  const text = facts(code, { words: ["coupon"] });
  assert.ok(text.includes("Coupon added") && !text.includes("Stopped"), text);
  let knot = "const a0=[1,2];"; for (let i = 1; i < 60; i++) knot += `const a${i}=[a${i - 1},a${i - 1}];`;
  const start = Date.now();
  scriptFacts(`${knot}go.onclick=()=>{send(a59)}`);
  assert.ok(Date.now() - start < 3000);
  assert.deepEqual(scriptFacts("go.onclick=()=>{alert('a')}", { stop: 0 }), []);
  assert.equal(scriptFacts("<html>"), null);
});

test("tableText puts lists side by side", () => {
  assert.equal(tableText({ labels: ["2024-01", "2024-02", "2024-03"], values: { all: [3, 4, 5] } }), "labels | all\n2024-01 | 3\n2024-02 | 4\n2024-03 | 5");
  assert.equal(tableText([{ a: 1, b: null }, { a: 2 }], "t"), "t: a | b\n1 | \n2 | ".replace("1 | \n", "1 | null\n"));
});

test("values under secret names never come out, in tables or where a handler uses them", () => {
  const text = facts(`const cfg={apiKey:"zz91kdQ",plan:"team",tokens:["ab12cd34"]},csrfToken="k3y-9f2a";const passwordError="Use at least 14 characters";go.onclick=()=>{fetch("/x",{method:"POST",body:JSON.stringify({csrfToken,plan:cfg.plan,k:cfg.apiKey})});alert(passwordError)}`)
    + tableText([{ session_id: "s-778899", n: 1 }]) + tableText({ auth: "Basic-77x", note: "ok" });
  has(text, "[hidden]", "Use at least 14 characters", "plan team", "sends POST /x");
  for (const s of ["zz91kdQ", "ab12cd34", "k3y-9f2a", "s-778899", "Basic-77x"]) assert.ok(!text.includes(s), `${s} in ${text}`);
});

/** What the script says of one button, given what buttonsInPage found of it. */
const button = (code, { name = 'button "Save"', handlers = [], keys = [], actions = [], path = [], parts = [] }) => {
  const el = ({ tag = "button", id = "", attributes = {}, ...e }) => ({ tag, id, classes: (e.class ?? "").split(" ").filter(Boolean), attributes });
  return (scriptFacts(code, { words: ["save"], buttons: [{ name, handlers: handlers.map((src) => ({ type: "click", src })), keys, actions, parts, html: [], path: path.map(el) }], src: "/app.js" }) ?? []).filter((f) => f.button === 0).map((f) => f.text).join("\n");
};

test("a button's code is found by the function the page keeps on it, whatever library put it there", () => {
  const save = '()=>{n>3?r("Too many"):fetch("/orders",{method:"POST"})}';
  has(button(`function x(n,r){return h("button",{onClick:${save}})}`, { handlers: [save] }), 'On click of button "Save"', "sends POST /orders", "n > 3");
});

test("a selector counts only when it fits this button", () => {
  const code = `document.querySelector(".js-save").addEventListener("click",()=>{location.href="/saved"});document.querySelectorAll("button, [href]").forEach(b=>b.addEventListener("click",()=>{location.href="/any"}));
    document.querySelector("#tools").addEventListener("click",e=>{if(e.target.closest(".js-print"))location.href="/print"});`;
  const text = button(code, { path: [{ class: "btn js-save" }, { tag: "div", id: "tools" }] });
  has(text, 'goes to "/saved"');
  assert.ok(!/any|print/.test(text), text);
  assert.equal(button(code, { path: [{ class: "btn js-other" }] }), "");
});

test("buttons found inside a box, in a list or made by the code itself", () => {
  has(button(`var b=document.querySelector(".js-notice"),n=b==null?void 0:b.querySelector("button");n==null||n.addEventListener("click",()=>{localStorage.setItem("seen","yes")})`, { path: [{ class: "x" }, { tag: "section", class: "js-notice" }] }), 'keeps "yes" as "seen"');
  has(button(`const all=document.getElementsByClassName("theme-toggle");Array.from(all).forEach(b=>{b.addEventListener("click",()=>{localStorage.setItem("theme","dark")})})`, { path: [{ class: "theme-toggle" }] }), 'keeps "dark" as "theme"');
  const made = `const link=(t)=>{const a=document.createElement("button");a.addEventListener("click",()=>{location.href="/made"});a.textContent=t;return a};document.body.append(link("Save"),link("Close"))`;
  has(button(made, { path: [{}] }), 'goes to "/made"');
  assert.equal(button(made, { name: 'button "Other"', path: [{}] }), "");
});

test("a method named in the HTML is taken from the class that is registered under that name", () => {
  has(button(`class A{save(){location.href="/a"}}class B{save(){location.href="/b"}}app.register("list",A);app.register("form",B)`, { actions: [{ event: "click", owner: "form", method: "save", near: [] }] }), 'goes to "/b"');
});

test("async code made for older browsers is followed, with its error branch", () => {
  const text = button(`var s=function(){return w(r().mark(function n(){var o;return r().wrap(function(n){for(;;)switch(n.prev=n.next){case 0:return n.prev=0,n.next=3,fetch("/orders",{method:"POST"});case 3:o=n.sent,document.querySelector("#out").textContent="Saved",n.next=9;break;case 6:n.prev=6,n.t0=n.catch(0),document.querySelector("#out").textContent="Offline";case 9:case"end":return n.stop()}},n,null,[[0,6]])}))()};document.getElementById("save").addEventListener("click",function(){s()})`, { path: [{ id: "save" }] });
  has(text, "sends POST /orders", '#out shows "Saved"', 'on an error:\n  - #out shows "Offline"');
});

test("a wrapper that only hands the click on says nothing", () => assert.equal(button(`const f=(...e)=>{r.current?.(...e)};h("button",{onClick:f})`, { handlers: ["(...e)=>{r.current?.(...e)}"] }), ""));

test("a sign-in header is hidden", () => assert.ok(!/abc123/.test(tableText({ headers: { authorization: "Bearer abc123def456", accept: "json" } }) + facts(`const h={authorization:"Bearer abc123def456",accept:"json",method:"POST"};fetch("/x",{headers:h})`))));

test("what a hook gives back is followed: an array, an object, a function kept with useCallback", () => {
  const code = `const useBox=()=>{const[open,setOpen]=useState(false);return[()=>{setOpen(true)},open]},useFind=()=>{const f=useCallback(()=>{fetch("/api/find")},[]);return{find:f}};
function Bar(){const[show]=useBox(),{find:e}=useFind();return h("div",{children:[h("button",{onClick:()=>show()},"New"),h("button",{onClick:()=>e()},"Find")]})}`;
  has(button(code, { name: 'button "New"', handlers: ["()=>show()"] }), "open becomes true");
  has(button(code, { name: 'button "Find"', handlers: ["()=>e()"] }), "sends GET /api/find");
});

test("a handler that is in the file more than once is found through the component that drew it, then by its event and label", () => {
  const bar = `()=>{const[p,s]=useState(1),[q,t]=useState(2);return h("div",{children:[h(K,{onShortcut:()=>{s(!0)}}),h("button",{onClick:()=>{s(!0)},children:"One"})]})}`;
  const text = button(`const A=()=>{const[z,s]=useState(9);return h("b",{onClick:()=>{s(!0)}})},B=${bar};`, { name: 'button "One"', handlers: ["()=>{s(!0)}"], parts: [bar] });
  has(text, "p becomes true"); assert.ok(!/\bz\b/.test(text), text);
});

test("Angular: the element that fits the page's button, by its fixed attributes or by the title it gets later", () => {
  const code = `function V(t,n){if(1&t){let e=S();h(0,"button",2),I("click",function(){return r(e),o(M().closed.emit())}),x()}}
let C=d({type:C,selectors:[["my-bar"]],consts:[["icon","",3,"click"],["icon","",1,"pin",3,"click"],["aria-label","Close",3,"click"]],template:function(e,i){1&e&&(h(0,"button",0),I("click",function(){return i.reset()}),x(),h(1,"button",0),I("click",function(){return i.pinned.emit(!i.on)}),x(),F(2,V,1,0,"button",2)),2&e&&(L("title","Reset all"),b(),L("title",i.on?"Unpin":"Pin"))}});`;
  has(button(code, { name: 'button "Pin"', path: [{ attributes: { icon: "" } }, { tag: "div" }, { tag: "my-bar" }] }), 'tells the parts around it "pinned": not i.on');
  has(button(code, { name: 'button "Close"', path: [{ attributes: { "aria-label": "Close" } }, { tag: "my-bar" }] }), 'tells the parts around it "closed"');
  assert.equal(button(code, { name: 'button "Other"', path: [{ attributes: { icon: "" } }, { tag: "my-bar" }] }), ""); // two fit, so neither is said
});

test("a handler that reads what this button doesn't have is for another", () => {
  const code = `document.querySelectorAll(".side a").forEach((a)=>a.addEventListener("click",(e)=>{document.getElementById(e.currentTarget.getAttribute("aria-controls")).hidden=!1}));`;
  const link = (attributes) => button(code, { name: 'link "Security"', path: [{ tag: "a", attributes }, { tag: "nav", class: "side" }] });
  has(link({ "aria-controls": "x" }), "is not hidden"); assert.equal(link({}), "");
});

test("conditions are said once, with their opposite as otherwise, and values that hold each other don't hang it", () => {
  const text = facts(`document.querySelector("#go").onclick=()=>{if(cart.total>50){fetch("/free");note.textContent="Free"}else{fetch("/paid")}}`, { labels: { go: 'button "Go"' } });
  assert.equal(text.match(/cart\.total > 50/g)?.length, 1, text); has(text, "otherwise:");
  facts(`var a=x?b.one("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",b):a,b=y?a.two("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",a):b;document.querySelector("#go").onclick=()=>{fetch("/x",{method:"POST",body:a+b+a+b})}`, { labels: { go: 'button "Go"' } });
  assert.ok(!/[\uE000-\uF7FF]/.test(facts(`document.querySelector("#go").onclick=()=>{note.textContent="\uE123 done \uE000"}`, { labels: { go: 'button "Go"' } })));
});

test("narrow cuts out the functions that count, with their parameters and what they call", () => {
  const filler = "var z0=[" + "1,".repeat(50) + "1];", code = `${filler}function save(a){fetch("/save/"+a)}${filler}const T=({id:e,onDone:t})=>{const x=async q=>{await save(e)};return h("button",{onClick:()=>{x()}})};${filler}class K{run(n){return go(n)}}`;
  const cut = narrow(code, ["()=>{x()}", "go(n)"]);
  has(cut, "({id:e,onDone:t})=>", 'function save(a){fetch("/save/"+a)}', "class K{run(n)"); assert.ok(!cut.includes("z0"), cut);
  has(button(cut, { name: 'button "Save"', handlers: ["()=>{x()}"] }), `sends GET "/save/" + id`);
  assert.equal(narrow(code, ["nowhere"]), "");
});

test("Vue: emit from setup tells the parts around it", () => has(button(`const B={setup(e,{emit:t}){const n=()=>{t("save",e.id)};return()=>h("button",{onClick:n},"Save")}}`, { handlers: ['()=>{t("save",e.id)}'] }), 'tells the parts around it "save": '));
