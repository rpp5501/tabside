import { test } from "node:test";
import assert from "node:assert/strict";
import { scriptFacts, tableText } from "../script-facts.js";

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
