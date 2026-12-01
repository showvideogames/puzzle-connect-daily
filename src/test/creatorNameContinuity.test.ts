/**
 * Creator public-name continuity, stated as tests.
 *
 * What a creator's public name is allowed to change, and what it must leave
 * alone, written against the real SQL in `supabase/migrations` on a disposable
 * in-process PostgreSQL (PGlite). Never connects to a hosted database.
 * Fictional data only: the boards are meaningless placeholder tokens.
 *
 * The requirements, for any creator whose only change is their name:
 *
 *   1. Creator link    – the creator page address (slug) stays the same, every
 *                        one of their puzzles keeps pointing at it, and people
 *                        who follow them still do.
 *   2. Existing byline – a puzzle already published keeps the credit it was
 *                        published with, and its row is not touched at all.
 *   3. Listed only     – the Community shelf shows exactly the puzzles the
 *                        creator listed, before and after: never a Public
 *                        link-only one, a Private one, or one they unlisted.
 *   4. No name matching – a guest or another creator using the same name is
 *                        never linked to this creator.
 *
 * These pass on `main` today because the read paths already behave this way.
 * They exist so that a future "change public name" feature (held in pull
 * request #131) can be added without quietly breaking any of them: the name
 * change is modelled here as the one thing such a feature may write, the
 * profile's display name.
 *
 * Deliberately NOT asserted: which credit a creator's NEXT puzzle carries
 * after a name change. That is a product decision for the founder.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { PGlite } from "@electric-sql/pglite";
import { applySchemaPlan, buildSchemaPlan } from "../../e2e/scripts/lib/schema";

type Created = { puzzle_id: string; share_id: string; short_code: string };
type Card = { title: string; creator_name: string; creator_slug: string | null; short_code: string };
type CreatorPage = {
  display_name: string;
  public_slug: string;
  follower_count: number;
  followed_by_me: boolean;
  listed_count: number;
  puzzles: Card[];
};

const OLD_NAME = "Fixture Early Name";
const NEW_NAME = "Fixture Later Name";

let db: PGlite;
// The unit suite runs in a simulated browser whose Blob and File cannot hand
// back their bytes, which the in-process database needs to unpack itself.
// Borrow Node's for this file only and put the originals back afterwards.
const browserBlob = globalThis.Blob;
const browserFile = globalThis.File;

async function actAs(id: string | null) {
  await db.query("select set_config('request.jwt.claims',$1,false)", [
    id ? JSON.stringify({ sub: id, role: "authenticated" }) : "",
  ]);
}

async function account(): Promise<string> {
  await actAs(null);
  const id = (await db.query<{ id: string }>("insert into auth.users default values returning id")).rows[0].id;
  const sub = "user_" + id.replace(/-/g, "");
  await db.query(
    "insert into auth.identities(user_id,provider,provider_id,identity_data) values ($1,'custom:platform',$2,$3::jsonb)",
    [id, sub, JSON.stringify({ sub })],
  );
  await actAs(id);
  await db.query("select * from public.ensure_account()");
  return id;
}

let boards = 0;
/** A structurally valid board made of placeholder tokens, never real puzzle content. */
function placeholderBoard() {
  boards++;
  const words = Array.from({ length: 16 }, (_, i) => `N${boards}Z${String.fromCharCode(65 + i)}`);
  return {
    mode: "classic",
    groups: [0, 1, 2, 3].map((g) => ({
      category: `Placeholder Group ${boards}-${g}`,
      words: words.slice(g * 4, g * 4 + 4),
      hint_word: null,
      category_emoji: null,
    })),
    word_order: words,
    rainbow_herring: null,
    rainbow_category_name: null,
    rainbow_hint_word: null,
    rainbow_category_emoji: null,
    alphabetize_completed: true,
  };
}

async function call<T>(as: string | null, sql: string, args: unknown[] = []): Promise<T> {
  await actAs(as);
  return (await db.query<{ r: T }>(`select ${sql} as r`, args)).rows[0].r;
}

const create = (as: string | null, credit: string, title: string, visibility: "public" | "private" = "public") =>
  call<Created>(as, "public.create_custom_puzzle($1,$2,$3,$4::jsonb)", [
    credit,
    title,
    visibility,
    JSON.stringify(placeholderBoard()),
  ]);
const setListed = (as: string, p: Created, listed: boolean) =>
  call<unknown>(as, "public.set_custom_puzzle_community_listing($1,$2)", [p.share_id, listed]);
const puzzlePage = (short: string) =>
  call<{ creator_name: string; creator_slug: string | null }>(null, "public.get_custom_puzzle_by_short_code($1)", [short]);
const shelf = (as: string | null, slug: string) => call<CreatorPage | null>(as, "public.get_creator_community($1)", [slug]);
const communityCards = async () =>
  (await call<{ items: Card[] }>(null, "public.list_community_puzzles(null,'newest',48,0)")).items;
const creatorSearch = async (q: string) =>
  (await call<{ items: { display_name: string; public_slug: string }[] }>(null, "public.search_community_creators($1)", [q])).items;

async function slugOf(uid: string): Promise<string | undefined> {
  await actAs(null);
  return (await db.query<{ public_slug: string }>("select public_slug from public.creator_profiles where user_id=$1", [uid]))
    .rows[0]?.public_slug;
}
async function puzzleRows(ids: string[]) {
  await actAs(null);
  return (await db.query("select to_jsonb(p) as row from public.custom_puzzles p where id = any($1::uuid[]) order by id", [ids]))
    .rows;
}
const titles = (page: CreatorPage | null) => (page?.puzzles ?? []).map((p) => p.title).sort();

// Fixture state shared by the tests below, captured before and after the name change.
let creator: string;
let follower: string;
let namesake: string;
let listedA: Created;
let listedB: Created;
let linkOnly: Created;
let privateOne: Created;
let unlisted: Created;
let guestSameName: Created;
let namesakeListed: Created;
let slugBefore: string;
let rowsBefore: unknown[];
let shelfBefore: CreatorPage;
let shelfAfter: CreatorPage;

beforeAll(async () => {
  globalThis.Blob = NodeBlob as unknown as typeof Blob;
  globalThis.File = NodeFile as unknown as typeof File;
  db = new PGlite();
  await applySchemaPlan(db, buildSchemaPlan({ includeSupabaseStubs: true, includeReset: false }));

  creator = await account();
  follower = await account();
  namesake = await account();

  listedA = await create(creator, OLD_NAME, "Fixture Listed One");
  listedB = await create(creator, OLD_NAME, "Fixture Listed Two");
  linkOnly = await create(creator, OLD_NAME, "Fixture Link Only");
  privateOne = await create(creator, OLD_NAME, "Fixture Private", "private");
  unlisted = await create(creator, OLD_NAME, "Fixture Listed Then Unlisted");
  await setListed(creator, listedA, true);
  await setListed(creator, listedB, true);
  await setListed(creator, unlisted, true);
  await setListed(creator, unlisted, false);

  // Same visible name, different people: a guest, and another signed-in creator.
  guestSameName = await create(null, NEW_NAME, "Fixture Guest Board");
  namesakeListed = await create(namesake, NEW_NAME, "Fixture Namesake Board");
  await setListed(namesake, namesakeListed, true);

  slugBefore = (await slugOf(creator))!;
  await call(follower, "public.set_creator_follow($1,$2)", [slugBefore, true]);
  rowsBefore = await puzzleRows([listedA, listedB, linkOnly, privateOne, unlisted].map((p) => p.puzzle_id));
  shelfBefore = (await shelf(follower, slugBefore))!;

  // ── The name-only change: the profile's display name, and nothing else. ──
  await actAs(null);
  await db.query("update public.creator_profiles set display_name=$2 where user_id=$1", [creator, NEW_NAME]);

  shelfAfter = (await shelf(follower, slugBefore))!;
}, 120_000);

afterAll(async () => {
  await db?.close();
  globalThis.Blob = browserBlob;
  globalThis.File = browserFile;
});

describe("a creator's name-only change", () => {
  it("starts from a real creator page under the earlier name", () => {
    expect(slugBefore).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(shelfBefore.display_name).toBe(OLD_NAME);
    expect(shelfBefore.followed_by_me).toBe(true);
  });

  it("keeps the creator page address, and the page now shows the new name", async () => {
    expect(await slugOf(creator)).toBe(slugBefore);
    expect(shelfAfter).not.toBeNull();
    expect(shelfAfter.public_slug).toBe(slugBefore);
    expect(shelfAfter.display_name).toBe(NEW_NAME);
  });

  it("keeps every existing puzzle linked to that same creator page", async () => {
    for (const p of [listedA, listedB, linkOnly]) {
      expect((await puzzlePage(p.short_code)).creator_slug).toBe(slugBefore);
    }
    const mine = (await communityCards()).filter((c) => [listedA.short_code, listedB.short_code].includes(c.short_code));
    expect(mine).toHaveLength(2);
    for (const card of mine) expect(card.creator_slug).toBe(slugBefore);
  });

  it("keeps followers and the listed count", () => {
    expect(shelfAfter.followed_by_me).toBe(true);
    expect(shelfAfter.follower_count).toBe(shelfBefore.follower_count);
    expect(shelfAfter.listed_count).toBe(shelfBefore.listed_count);
  });

  it("leaves the credit on already published puzzles as it was", async () => {
    for (const p of [listedA, listedB, linkOnly]) {
      expect((await puzzlePage(p.short_code)).creator_name).toBe(OLD_NAME);
    }
    for (const card of shelfAfter.puzzles) expect(card.creator_name).toBe(OLD_NAME);
    for (const card of (await communityCards()).filter((c) => c.creator_slug === slugBefore)) {
      expect(card.creator_name).toBe(OLD_NAME);
    }
    const library = await call<{ items: { title: string; creator_name: string }[] }>(
      creator,
      "public.list_my_custom_puzzles($1,$2)",
      [24, 0],
    );
    expect(library.items).toHaveLength(5);
    for (const item of library.items) expect(item.creator_name).toBe(OLD_NAME);
  });

  it("does not touch any puzzle row", async () => {
    const after = await puzzleRows([listedA, listedB, linkOnly, privateOne, unlisted].map((p) => p.puzzle_id));
    expect(after).toEqual(rowsBefore);
  });

  it("shows only listed puzzles on the Community shelf, before and after", async () => {
    const listedOnly = ["Fixture Listed One", "Fixture Listed Two"];
    expect(titles(shelfBefore)).toEqual(listedOnly);
    expect(titles(shelfAfter)).toEqual(listedOnly);
    expect(titles(await shelf(null, slugBefore))).toEqual(listedOnly);

    const everywhere = (await communityCards()).map((c) => c.title);
    for (const hidden of ["Fixture Link Only", "Fixture Private", "Fixture Listed Then Unlisted"]) {
      expect(everywhere).not.toContain(hidden);
    }
  });

  it("is found in creator search under the new name, at the same address", async () => {
    const found = await creatorSearch(NEW_NAME);
    expect(found.filter((c) => c.public_slug === slugBefore)).toHaveLength(1);
    expect((await creatorSearch(OLD_NAME)).filter((c) => c.public_slug === slugBefore)).toHaveLength(0);
  });

  it("never links by name: a guest and another creator with the same name stay separate", async () => {
    const guest = await puzzlePage(guestSameName.short_code);
    expect(guest.creator_name).toBe(NEW_NAME);
    expect(guest.creator_slug).toBeNull();

    const otherSlug = await slugOf(namesake);
    expect(otherSlug).toBeTruthy();
    expect(otherSlug).not.toBe(slugBefore);
    expect(titles(await shelf(null, otherSlug!))).toEqual(["Fixture Namesake Board"]);
    expect(titles(shelfAfter)).not.toContain("Fixture Namesake Board");
    expect(titles(shelfAfter)).not.toContain("Fixture Guest Board");
  });
});
