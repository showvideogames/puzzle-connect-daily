import assert from "node:assert/strict";
import { test } from "node:test";
import { makeRoomCodeHandler } from "./mega-room-code-handler.mjs";

const on = { VERCEL: "1", MEGA_ROOM_CODES_GATEWAY: "on", MEGA_ROOM_CODE_RATE_KEY: "00".repeat(32) };
function req(address, body = { code: "ABCD2345" }) {
  return { method: "POST", headers: { "content-type": "application/json", "x-vercel-forwarded-for": address }, body };
}
async function send(handler, request) {
  const out = { headers: {} };
  const response = {
    setHeader: (k,v) => { out.headers[k] = v; },
    status: (v) => { out.status = v; return response; },
    json: (v) => { out.body = v; },
  };
  await handler(request, response);
  return out;
}
test("feature off and missing trusted network never call the resolver", async () => {
  let calls = 0;
  const resolve = async () => { calls++; };
  assert.equal((await send(makeRoomCodeHandler({env:{},resolve}), req("192.0.2.1"))).status,404);
  const noTrustedHeader = req(undefined);
  noTrustedHeader.headers["x-forwarded-for"] = "192.0.2.1";
  assert.equal((await send(makeRoomCodeHandler({env:on,resolve}),noTrustedHeader)).status,503);
  assert.equal((await send(makeRoomCodeHandler({env:on,resolve}),req("192.0.2.1",{code:"bad"}))).status,400);
  assert.equal(calls,0);
});
test("a restricted network does not stop a different guest from joining", async () => {
  let first;
  const resolve = async (_code,bucket) => {
    assert.match(bucket,/^[0-9a-f]{64}$/);
    if (!first) first = bucket;
    if (first === bucket) return { error:"rate-limited" };
    return { room_id:"123456abcdef", ignored:"not returned" };
  };
  const handler = makeRoomCodeHandler({env:on,resolve,now:()=>0});
  assert.equal((await send(handler,req("192.0.2.1"))).status,429);
  assert.equal((await send(handler,req("::ffff:192.0.2.1"))).status,429);
  const success = await send(handler,req("192.0.2.2"));
  assert.equal(success.status,200);
  assert.deepEqual(success.body,{room_id:"123456abcdef"});
  assert.equal(success.headers["Cache-Control"],"private, no-store");
});
test("IPv6 peers on one local network share the same short-lived bucket", async () => {
  let now = 12345;
  const buckets = [];
  const resolve = async (_code,bucket) => { buckets.push(bucket); return {error:"invalid"}; };
  const handler = makeRoomCodeHandler({env:on,resolve,now:()=>now});
  for (const ip of ["2001:db8::1","2001:0db8:0:0::abcd","2001:db8:0:1::1"]) {
    assert.equal((await send(handler,req(ip))).status,404);
  }
  assert.equal(buckets[0],buckets[1]);
  assert.notEqual(buckets[0],buckets[2]);
  now += 3_600_000;
  await send(handler,req("2001:db8::1"));
  assert.notEqual(buckets[0],buckets[3]);
});
