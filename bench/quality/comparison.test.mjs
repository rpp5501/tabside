import {test} from "node:test";
import assert from "node:assert/strict";
import {coverage,geminiComparison} from "./comparison.mjs";
const cases = [{id:"a",tabs:["page"],checks:{num:[{v:11,tol:0}]}},{id:"b",tabs:["page2"],checks:{num:[{v:3,tol:0}]}}];
test("coverage includes missing and failed trials without calling them correct or wrong answers",()=>{
  assert.deepEqual(coverage(cases,{a:[{answer:"11"},{answer:"",error:"timeout"}]}),{
    plannedCases:2,answeredCases:1,attemptedCases:1,completedSamples:1,failedSamples:1,missingCases:1,unversionedSamples:2});
});
test("matched comparison excludes missing baseline, stale versions and unmatched repetitions",()=>{
  assert.equal(geminiComparison(cases,{gemini:{a:[{answer:"11"}]}},"current").status,"pending_baseline");
  const systems={gemini:{a:[{answer:"11",suiteHash:"current",sample:0},{answer:"11",suiteHash:"current",sample:1}]},
    "gemini-in-chrome":{a:[{answer:"12",suiteHash:"stale",sample:0},{answer:"11",suiteHash:"current",sample:1}]}};
  const result=geminiComparison(cases,systems,"current");
  assert.equal(result.matchedCases,1);assert.equal(result.matchedSamples,1);assert.equal(result.difference.mean,0);
  assert.equal(result.pairs[0].chromeModel,"unknown");
});
