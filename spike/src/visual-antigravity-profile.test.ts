import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { test } from "node:test";
import { GoogleSession } from "../../plugin/src/adapters/antigravity/handoff-profile.ts";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";
import { agFetchName } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";

const headers = { authorization:"Bearer test-only" };
const route = { host:"daily-cloudcode-pa.googleapis.com", protocol:"https:" as const, port:443,
  platform:"antigravity", url:"/v1internal:streamGenerateContent?alt=sse" };
const bootstrap = { ...route, url:"/v1internal:loadCodeAssist" };
const project = "synthetic-project";
const metadata = { cloudaicompanionProject:project, gcpManaged:false, isWorkspaceUser:false };
const id = randomUUID(), trajectory = randomUUID();
const labels = { cascade_id:id, root_cascade_id:id, trajectory_id:trajectory, last_step_index:"0", trajectory_source:"CORTEX_TRAJECTORY_SOURCE_AGENT_API" };
const request = { labels, tools:[{functionDeclarations:[{name:agFetchName,description:CORE_FETCH_REF_MARKER}]}],
  contents:[{role:"user",parts:[{text:"<USER_REQUEST>\n上次定了哪版？\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>"}]}]};
const body = { request, project, model:"gemini-4-flash", userAgent:"antigravity", requestType:"agent",
  requestId:"agent/"+id+"/1797390414448/"+trajectory+"/1" };

test("App requires its own successful first-party Code Assist profile and exact root request", () => {
  const google = new GoogleSession();
  const allow = () => google.peer(route,headers,body);
  assert.equal(allow(),null);
  const accept = google.bootstrap(bootstrap,headers)!;
  accept(200,gzipSync(JSON.stringify(metadata)),"gzip");
  const peer = allow()!;
  assert.equal(peer.host,"antigravity");
  assert.equal(peer.session,id);
  assert.equal(peer.account,google.account);
  assert.ok(peer.turn);
  for (const change of [{ authorization:"Bearer sk-api" },{ origin:"https://example.org" },{ "x-api-key":"key" },
      { "x-cam-session":id }]) assert.equal(google.peer(route,{...headers,...change},body),null);
  for (const change of [{host:"example.org"},{platform:"gemini-cli"},{protocol:"http:" as const},{port:8443},{url:"/v1internal:countTokens"}])
    assert.equal(google.peer({...route,...change},headers,body),null);
  for (const change of [{model:"claude"},{userAgent:"gemini-cli"},{requestType:"summary"},
      {requestId:"bad"},{request:{...request,tools:[]}}, {request:{...request,contents:[]}},
      ...[{cascade_id:randomUUID()},{trajectory_id:randomUUID()},{root_cascade_id:randomUUID()},{last_step_index:"4"},
        {trajectory_source:"CORTEX_TRAJECTORY_SOURCE_SUBAGENT"}].map(c=>({request:{...request,labels:{...labels,...c}}}))])
    assert.equal(google.peer(route,headers,{...body,...change}),null);
  assert.equal(allow()?.session,id);
  for (const [auth,b] of [[{authorization:"Bearer other"},body],[headers,{...body,project:"foreign"}]] as const) {
    assert.equal(google.peer(route,auth,b),null);
    assert.equal(google.account,undefined);
    assert.equal(allow(),null);
    google.bootstrap(bootstrap,headers)!(200,Buffer.from(JSON.stringify(metadata)));
  }
  google.bootstrap(bootstrap,headers)!(403,Buffer.from("{}"));
  assert.equal(allow(),null);
});

test("Unbound, managed or malformed sessions stay local, including stale out-of-order profile responses", () => {
  const google = new GoogleSession();
  assert.equal(google.bootstrap(route,headers),null);
  for (const value of [null, {}, {...metadata, gcpManaged:true}, {...metadata,isWorkspaceUser:true}, {...metadata,cloudaicompanionProject:null}]) {
    google.bootstrap(bootstrap,headers)!(200,Buffer.from(JSON.stringify(value)));
    assert.equal(google.account,undefined);
  }
  const old = google.bootstrap(bootstrap,headers)!;
  google.bootstrap(bootstrap,headers)!(200,Buffer.from("wrong response"));
  old(200,Buffer.from(JSON.stringify(metadata)));
  assert.equal(google.account,undefined);
});
