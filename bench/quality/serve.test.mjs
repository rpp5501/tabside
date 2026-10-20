import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Script } from "node:vm";
import { startServer } from "./serve.mjs";
import { CASES } from "./cases.mjs";
import { loadAnswers, failed } from "./score.mjs";

test("worksheet preserves repeats/metadata, marks blocked trials and rejects bad writes", {timeout:30000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "aisp-quality-server-"));
  const resultsDir = join(dir, "results");
  let server;
  try {
    server = await startServer(0, { resultsDir, fixturesDir: join(dir, "fixtures") });
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = (url, options = {}) => fetch(url, {...options, signal:AbortSignal.timeout(5000)});
    const post = (body, origin = base) => request(base + "/api/gemini", { method: "POST", headers: {"Content-Type":"application/json", Origin:origin}, body: JSON.stringify(body) });
    const html = await request(base + "/capture").then(r => r.text());
    for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new Script(script));
    const embedded = JSON.parse(html.match(/const CASES = (.*);/)[1]);
    assert.equal(embedded.length, CASES.length);
    assert.ok(embedded.every(c => !("reference" in c) && !("checks" in c)));
    const id = CASES[0].id;
    for (const sample of [0, 1, 2]) {
      const r = await post({ id, sample, answer: `synthetic answer ${sample}`, metadata: {model:"test-model",mode:"test-mode",chromeVersion:"test-version"}, firstMs:10,doneMs:20 });
      assert.equal(r.status, 204);
    }
    assert.equal((await post({id,sample:3,answer:"",error:"blocked"})).status, 204);
    for (const body of [{id:"typo",answer:"x"}, {id,answer:""}, {id,answer:"x",sample:-1}, {id,answer:"x",firstMs:30,doneMs:20}, {id,answer:"x",doneMs:-1}]) assert.equal((await post(body)).status, 400);
    assert.equal((await post({id,answer:"bad"}, "https://unrelated.example")).status,403);
    const stored = loadAnswers(resultsDir)["gemini-in-chrome"][id];
    assert.equal(stored.length,4);
    assert.equal(stored[1].answer,"synthetic answer 1");
    assert.equal(stored[1].metadata.model,"test-model");
    assert.equal(stored[1].suiteHash.length,64);
    assert.ok(failed(stored[3]));
    assert.equal(JSON.parse(readFileSync(join(resultsDir,"gemini-in-chrome.json"),"utf8"))[id].answer,"synthetic answer 0");
    assert.equal((await request(base + "/api/benchmark").then(r=>r.json())).cases,CASES.length);
    assert.equal((await request(base + "/f/cases.mjs")).status,404);
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); }
    rmSync(dir,{recursive:true,force:true});
  }
});
