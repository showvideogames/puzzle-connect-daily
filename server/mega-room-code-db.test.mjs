import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("room-code SQL restricts lookups, admits separate networks and expires codes", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
      CREATE TABLE public.mega_rooms(id text PRIMARY KEY, mode text, over boolean);
      CREATE TABLE public.mega_room_players(room_id text, name text, joined_at timestamptz);
      CREATE FUNCTION public.mega__player(id text, token text) RETURNS text LANGUAGE SQL
      AS 'SELECT CASE token WHEN ''a-test-host'' THEN ''Fixture host'' WHEN ''a-test-guest'' THEN ''Fixture guest'' END';
      INSERT INTO public.mega_rooms VALUES ('012345abcdef','room',false);
      INSERT INTO public.mega_room_players VALUES ('012345abcdef','Fixture host',now()-interval '3 minutes'),('012345abcdef','Fixture guest',now());
    `);
    await db.exec(await fs.readFile(new URL("../supabase/drafts/mega/0023_mega_room_codes.sql", import.meta.url),"utf8"));
    const value = async (sql, p=[]) => (await db.query(sql,p)).rows[0]?.v;
    const code = await value("select public.mega_get_room_code('012345abcdef','a-test-host') as v");
    assert.match(code.code,/^[0-9A-HJKMNP-TV-Z]{8}$/);
    assert.deepEqual(await value("select public.mega_get_room_code('012345abcdef','a-test-guest') as v"),{error:"unavailable"});
    for (const role of ["anon","authenticated","service_role"]) {
      assert.equal(await value("select has_function_privilege($1,'public.mega_resolve_room_code(text,text)','execute') as v",[role]),false);
    }
    const query = (bucket) => value("select public.mega_resolve_room_code($1,$2) as v",[code.code,bucket.repeat(64)]);
    await db.exec("set role mega_room_code_gateway");
    for (let i=0;i<12;i++) assert.deepEqual(await query("a"),{room_id:"012345abcdef"});
    assert.deepEqual(await query("a"),{error:"rate-limited"});
    assert.deepEqual(await query("b"),{room_id:"012345abcdef"});
    await db.exec("reset role; update public.mega_room_codes set expires_at=now()-interval '1 second'");
    assert.deepEqual(await query("b"),{error:"invalid"});
  } finally {
    await db.close();
  }
});
