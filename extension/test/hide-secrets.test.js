import { test } from "node:test";
import assert from "node:assert/strict";
import { hideSecrets } from "../tools.js";

test("inspect_page hides keys, tokens and secret field values, and leaves ordinary code readable", () => {
  const secret = ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl", 'csrfToken:"a8f3k2"', '"api_key": "live-4242"', "Authorization:'Basic-dXNlcg=='", "https://x.test/a?token=abc123&page=2",
    "0cdb98d788b15a422a65e7f2fcecff5b", '{\\"accessToken\\":\\"zz91kd\\"}', "hunter22"];
  const out = hideSecrets(secret.join("\n"), ["hunter22"]);
  for (const s of ["eyJ", "a8f3k2", "live-4242", "dXNlcg", "abc123", "0cdb98", "zz91kd", "hunter22"]) assert.ok(!out.includes(s), `${s} in ${out}`);
  assert.ok(out.includes("&page=2"));
  const code = `if(price<120)return;const passwordError="Use at least 14 characters",size={width:"wide",price:131};fetch("/api/members?team=41&keepFiles=30")`;
  assert.equal(hideSecrets(code), code);
});
