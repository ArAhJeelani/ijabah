import assert from "node:assert/strict";
import { test } from "node:test";
import { duas } from "../data/duas.ts";
import {
  communities, composedUmmahDuaId, findCommunity, resourcesCheckedOn, sourceLabel,
} from "../data/ummahCorner.ts";
import { clearRemembered, readRemembered, recordRemembered, rememberedKey } from "./ummahReflection.ts";

const library = new Map(duas.map(dua => [dua.id, dua]));
// Organizations whose pages were opened and read on the checked date.
const verifiedHosts = ["www.icrc.org", "www.msf.org", "www.unicef.org", "www.palestinercs.org"];

test("the three communities keep their order and every du’a comes from the existing library", () => {
  assert.deepEqual(communities.map(c => c.id), ["palestine", "sudan", "congo"]);
  assert.equal(findCommunity("sudan").id, "sudan");
  assert.equal(findCommunity("unknown").id, "palestine");
  assert.equal(findCommunity(null).id, "palestine");
  for (const community of communities) {
    assert.equal(new Set(community.duaIds).size, community.duaIds.length, community.id);
    for (const id of community.duaIds) assert.ok(library.has(id), `${community.id}: ${id} is not in the library`);
  }
});

test("sourced du’as are Qur’anic with a verifiable link; the composed du’a is never presented as Qur’an or hadith", () => {
  for (const community of communities) {
    const sourced = community.duaIds.filter(id => id !== composedUmmahDuaId).map(id => library.get(id)!);
    assert.ok(sourced.length >= 3, community.id);
    for (const dua of sourced) {
      assert.match(dua.reference, /^Qur’an · /, dua.id);
      assert.match(dua.url ?? "", /^https:\/\/quran\.com\/\d+\/\d+/, dua.id);
      assert.equal(sourceLabel(dua.reference), "Qur’an");
    }
  }
  const composed = library.get(composedUmmahDuaId)!;
  // The ID must never change: people have it saved in their organizers.
  assert.equal(composed.id, "community-ummah");
  assert.equal(sourceLabel(composed.reference), "Composed supplication · not from the Qur’an or hadith");
  assert.match(composed.reference, /^Composed supplication/);
  assert.doesNotMatch(composed.reference, /prophetic|sunnah|bukhari|sahih|narrated|tirmidhi|abu dawud/i);
  assert.equal(composed.url, undefined);
});

test("every outside link goes to a verified organization over https, without tracking parameters", () => {
  assert.match(resourcesCheckedOn, /^\d{4}-\d{2}-\d{2}$/);
  for (const community of communities) {
    const links = [
      ...community.understand.map(q => q.url),
      ...community.resources.flatMap(r => [r.learnUrl, r.giveUrl].filter((u): u is string => Boolean(u))),
    ];
    assert.ok(community.understand.length >= 2 && community.resources.length >= 3, community.id);
    for (const link of links) {
      const url = new URL(link);
      assert.equal(url.protocol, "https:", link);
      assert.ok(verifiedHosts.includes(url.hostname), `${link} is not a verified organization page`);
      assert.equal(url.search, "", `${link} carries query parameters`);
    }
    for (const quote of community.understand) {
      assert.ok(quote.text.length > 20 && !/\d{2,}[,.]?\d*\s*(people|children|killed|displaced)/i.test(quote.text),
        "quotations carry no casualty or displacement figures");
    }
  }
});

function memory() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test("the private reflection keeps only the last date per community, per account, with no counts", () => {
  const storage = memory();
  const mine = rememberedKey("account-a"), guest = rememberedKey();
  assert.deepEqual(readRemembered(storage, mine), {});
  recordRemembered(storage, mine, "sudan", "2026-12-02");
  recordRemembered(storage, mine, "sudan", "2026-12-03");
  const result = recordRemembered(storage, mine, "congo", "2026-12-03");
  assert.deepEqual(result, { sudan: "2026-12-03", congo: "2026-12-03" });
  assert.deepEqual(JSON.parse(storage.values.get(mine)!), result, "only dates are stored");
  assert.deepEqual(readRemembered(storage, guest), {}, "accounts and guests are kept apart");
  assert.deepEqual(clearRemembered(storage, mine), {});
  assert.equal(storage.values.has(mine), false);
});

test("the reflection ignores tampered data and never breaks when storage is unavailable", () => {
  const storage = memory();
  const key = rememberedKey();
  storage.values.set(key, JSON.stringify({ sudan: "yesterday", palestine: "2026-12-01", count: 99, congo: 5 }));
  assert.deepEqual(readRemembered(storage, key), { palestine: "2026-12-01" });
  storage.values.set(key, "{not json");
  assert.deepEqual(readRemembered(storage, key), {});
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("blocked"); } };
  assert.deepEqual(readRemembered(broken, key), {});
  assert.deepEqual(recordRemembered(broken, key, "palestine", "2026-12-03"), { palestine: "2026-12-03" });
  assert.deepEqual(clearRemembered(null, key), {});
});
