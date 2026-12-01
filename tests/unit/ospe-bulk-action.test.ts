import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import ts from "typescript";
import { validateOspeBulkItem, matchesOspeBulkReplay } from "../../src/lib/admin/ospe-bulk.ts";
import { isOspeStationImageFile, OSPE_STATION_IMAGE_MAX_BYTES } from "../../src/lib/study/upload-rules.ts";
import { sha256Hex, verifyStoredOspeImageBytes } from "../../src/lib/admin/ospe-replay-verify.ts";

// Execute the actual action module with a closed set of in-memory dependency
// doubles. Never connect to Supabase, storage, or a running Next.js server.
const source = fs.readFileSync(new URL("../../src/lib/actions/ospe-stations.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const ID = "2aa55ccd-1b94-4eb7-9e23-0a4a90000001";
const YEAR = "year-1";
const IMG = "test-image";
type Stored = Record<string, unknown>;
type Result = { id: string } | { error: string };
const bytes = (text: string) => new TextEncoder().encode(text);

function harness() {
  const records = new Map<string, Stored>();
  const objects = new Map<string, Uint8Array>();
  const events: string[] = [];
  const logs: string[] = [];
  let sequence = 0;
  let clock = 0;
  const tick = () => `2026-12-01T00:00:00.${String(++clock).padStart(6, "0")}+00:00`;
  const hooks: {
    beforeUpdate?: (id: string) => void | Promise<void>;
    afterUpdate?: (id: string) => void;
    onGet?: () => void;
  } = {};
  const state = { year: YEAR, subjectYear: YEAR, permission: true, classAccess: true,
    authenticated: true, failPut: false, insert: "normal", update: "normal", readError: false, deleted: false,
    stream: "normal" };

  // Mirrors the D3 reference guard: a key any row (live or soft-deleted) holds is refused.
  const referenced = (key: string) => [...records.values()].some((r) => r.r2_object_key === key);

  const db = {
    auth: { getUser: async () => ({ data: { user: state.authenticated ? { id: "admin-1" } : null } }) },
    rpc: async (name: string, args: Record<string, string>) => {
      if (name === "has_permission") return { data: state.permission, error: null };
      if (name === "admin_can_access_year") return { data: state.classAccess, error: null };
      if (name === "get_ospe_station_for_admin") {
        if (state.readError) return { data: null, error: { message: "unavailable" } };
        const row = records.get(args.p_station_id);
        return row ? { data: { ...row }, error: null } : { data: null, error: { message: "ospe_not_found" } };
      }
      if (name === "authorize_study_object_discard") {
        if (referenced(args.p_object_key)) return { data: null, error: { message: "study_object_denied" } };
        return { data: args.p_object_key, error: null };
      }
      throw Error("Unexpected RPC: " + name);
    },
    from(table: string) {
      if (table === "subjects") return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { year_id: state.subjectYear }, error: null }) }) }) };
      assert.equal(table, "ospe_stations");
      return {
        // select("id").eq("id", id).is("deleted_at", null).maybeSingle()
        select: (columns: string) => {
          assert.ok(!/r2_/.test(columns), "private columns must not be selected through the table API");
          return { eq: (_column: string, id: string) => ({ is: () => ({
            maybeSingle: async () => {
              const row = records.get(id);
              return { data: row && !row.deleted_at && !state.deleted ? { id } : null, error: null };
            },
          }) }) };
        },
        insert: (row: Stored) => ({ select: () => ({ single: async () => {
          const id = String(row.id ?? "single-id");
          events.push("insert:" + id);
          if (state.insert === "reject") return { data: null, error: { code: "23514" } };
          if (records.has(id)) return { data: null, error: { code: "23505" } };
          if (state.insert === "ambiguous-no-commit") return { data: null, error: { code: "FETCH_ERROR" } };
          records.set(id, { ...row, id, updated_at: tick(), deleted_at: null });
          return state.insert === "ambiguous-commit"
            ? { data: null, error: { code: "FETCH_ERROR" } }
            : { data: { id }, error: null };
        } }) }),
        // update(fields).eq("id", id)[.eq("updated_at", token)].is("deleted_at", null).select(cols).maybeSingle()
        update: (fields: Stored) => {
          const filters: { id?: string; token?: string; active?: boolean } = {};
          const chain = {
            eq(column: string, value: string) {
              assert.ok(!/^r2_/.test(column), "private columns must not be filtered");
              if (column === "id") filters.id = value;
              else if (column === "updated_at") filters.token = value;
              else throw Error("Unexpected filter " + column);
              return chain;
            },
            is(column: string, value: null) {
              assert.equal(column, "deleted_at"); assert.equal(value, null);
              filters.active = true;
              return chain;
            },
            select(columns: string) {
              assert.ok(!/r2_/.test(columns), "private columns must not be returned through the table API");
              return { maybeSingle: async () => {
                const id = String(filters.id);
                events.push("update:" + id);
                await hooks.beforeUpdate?.(id);
                if (state.update === "throw-no-commit") throw new TypeError("fetch failed");
                if (state.update === "reject") return { data: null, error: { code: "23514" } };
                const row = records.get(id);
                const visible = row && (!filters.active || (!row.deleted_at && !state.deleted));
                const tokenOk = filters.token === undefined || row?.updated_at === filters.token;
                if (!row || !visible || !tokenOk || state.update === "zero-row") return { data: null, error: null };
                if (state.update === "ambiguous-no-commit") return { data: null, error: { code: "FETCH_ERROR" } };
                const updated = { ...row, ...fields, id, updated_at: tick() };
                records.set(id, updated);
                hooks.afterUpdate?.(id);
                if (state.update === "ambiguous-commit") return { data: null, error: { code: "FETCH_ERROR" } };
                if (state.update === "throw-commit") throw new TypeError("fetch failed");
                return { data: { id, updated_at: updated.updated_at }, error: null };
              } };
            },
          };
          return chain;
        },
      };
    },
  };
  const mocks: Record<string, unknown> = {
    "next/cache": { revalidatePath: () => {} },
    "next/navigation": { redirect: (url: string) => { throw Error("redirect:" + url); } },
    "@/lib/admin/selected-class": { readAdminSelectedYearId: async () => state.year },
    "@/lib/errors/safe-action-error": { actionRpcResult: (_s: string, e: unknown) => (e ? { error: "rpc_failed" } : {}), clientActionFailed: () => ({ error: "upload_failed" }), toClientActionError: () => "insert_failed" },
    "@/lib/supabase/server": { createClient: async () => db },
    "@/lib/r2/presign": {
      putR2Object: async ({ key, body }: { key: string; body: Uint8Array }) => { events.push("put:" + key); if (!state.failPut) objects.set(key, new Uint8Array(body)); return state.failPut ? { error: "failed" } : {}; },
      deleteR2Object: async ({ key }: { key: string }) => { events.push("delete:" + key); objects.delete(key); },
      fetchR2ObjectStream: async ({ key }: { key: string; signal?: AbortSignal }) => {
        events.push("get:" + key);
        hooks.onGet?.();
        if (state.stream === "throw") throw new Error("network");
        if (state.stream === "status500") return new Response("x", { status: 500 });
        if (state.stream === "error") return { error: "r2_download_failed:500" };
        const body = objects.get(key);
        if (!body) return new Response("missing", { status: 404 });
        const payload = state.stream === "oversize" ? new Uint8Array([...body, ...bytes("-extra-bytes")]) : body;
        const headers: Record<string, string> = {};
        if (state.stream === "clength") headers["content-length"] = String(body.byteLength + 1);
        return new Response(payload as BodyInit, { status: 200, headers });
      },
    },
    "@/lib/study/upload-rules": { isOspeStationImageFile, OSPE_STATION_IMAGE_MAX_BYTES },
    "@/lib/actions/study-content": { allocateStudyObjectKey: async () => { const key = "study-content/test/admin/" + ++sequence; events.push("allocate:" + key); return { key }; } },
    "@/lib/actions/content-bin": {},
    "@/lib/admin/ospe-bulk": { validateOspeBulkItem, matchesOspeBulkReplay },
    "@/lib/admin/ospe-replay-verify": { sha256Hex, verifyStoredOspeImageBytes },
  };
  const mod = { exports: {} };
  const load = (name: string) => { assert.ok(Object.hasOwn(mocks, name), "Unexpected module: " + name); return mocks[name]; };
  const fakeConsole = { warn: (m: string) => logs.push(String(m)), error: () => {}, info: () => {}, log: () => {} };
  new Function("require", "module", "exports", "console", compiled)(load, mod, mod.exports, fakeConsole);
  return { records, objects, events, logs, state, hooks, actions: mod.exports as {
    createOspeStationDraft: (fd: FormData) => Promise<Result>;
    createOspeStation: (fd: FormData) => Promise<Result>;
    updateOspeStation: (id: string, fd: FormData) => Promise<{ error?: string }>;
    setOspeStationStatus: (id: string, status: "draft" | "published") => Promise<{ error?: string }>;
  } };
}
type Harness = ReturnType<typeof harness>;
function form(changes: Record<string, string | File> = {}) {
  const fd = new FormData();
  const values = { requestId: ID, yearId: YEAR, subjectId: "subject-1", title: "Station", answer: "Answer", sortOrder: "0",
    status: "published", image: new File([IMG], "test.webp", { type: "image/webp" }), ...changes };
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}
const keysOf = (h: Harness) => [...h.objects.keys()];
const sideEffects = (h: Harness) => h.events.filter(x => /^(allocate|put|delete|insert|update):/.test(x));
const UNCONFIRMED = "Station update not confirmed. Reload the station before retrying.";
const CHANGED = "This station was changed by another edit or is no longer available. Reload before retrying.";

describe("actual OSPE action with isolated storage/database doubles", () => {
  it("saves draft only and replays without another upload", async () => {
    const h = harness();
    assert.deepEqual(await h.actions.createOspeStationDraft(form()), { id: ID });
    assert.equal(h.records.get(ID)?.status, "draft");
    assert.deepEqual(await h.actions.createOspeStationDraft(form()), { id: ID });
    assert.equal(h.records.size, 1);
    assert.equal(h.objects.size, 1);
    assert.equal(h.events.filter(x => x.startsWith("put:")).length, 1);
  });
  it("denies invalid input, stale class, wrong subject, missing permission or unreadable replay before allocation", async () => {
    for (const [state, fields] of [
      [{}, { sortOrder: "NaN" }], [{}, { requestId: "bad" }],
      [{}, { image: new File(["x"], "x.pdf", { type: "application/pdf" }) }],
      [{ year: "other" }, {}], [{ subjectYear: "other" }, {}],
      [{ permission: false }, {}], [{ classAccess: false }, {}],
      [{ authenticated: false }, {}], [{ readError: true }, {}],
    ] as const) {
      const h = harness(); Object.assign(h.state, state);
      assert.ok("error" in await h.actions.createOspeStationDraft(form(fields)));
      assert.deepEqual(h.events, []);
    }
  });
  it("rejects mismatched replay and deleted draft without allocating", async () => {
    const h = harness();
    await h.actions.createOspeStationDraft(form());
    h.events.length = 0;
    assert.ok("error" in await h.actions.createOspeStationDraft(form({ answer: "Other" })));
    h.state.deleted = true;
    assert.ok("error" in await h.actions.createOspeStationDraft(form()));
    assert.deepEqual(sideEffects(h), []);
  });
  it("retains committed image after response loss and reconciles on retry", async () => {
    const h = harness(); h.state.insert = "ambiguous-commit";
    assert.ok("error" in await h.actions.createOspeStationDraft(form()));
    assert.equal(h.objects.size, 1);
    assert.equal(h.records.size, 1);
    h.state.insert = "normal";
    assert.deepEqual(await h.actions.createOspeStationDraft(form()), { id: ID });
    assert.equal(h.objects.size, 1);
    assert.equal(h.events.filter(x => x.startsWith("put:")).length, 1);
  });
  it("cleans allocated image only for definite rejection or upload failure", async () => {
    for (const state of [{ insert: "reject" }, { failPut: true }]) {
      const h = harness(); Object.assign(h.state, state);
      assert.ok("error" in await h.actions.createOspeStationDraft(form()));
      assert.equal(h.records.size, 0);
      assert.equal(h.objects.size, 0);
      assert.equal(h.events.filter(x => x.startsWith("delete:")).length, 1);
    }
  });
  it("retains an allocated image after an ambiguous insert that did not commit", async () => {
    const h = harness(); h.state.insert = "ambiguous-no-commit";
    assert.ok("error" in await h.actions.createOspeStationDraft(form()));
    assert.equal(h.events.filter(x => x.startsWith("delete:")).length, 0);
    assert.equal(h.objects.size, 1);
  });
  it("concurrent duplicate requests cannot create two rows or delete winner image", async () => {
    const h = harness();
    const results = await Promise.all([h.actions.createOspeStationDraft(form()), h.actions.createOspeStationDraft(form())]);
    assert.equal(results.filter(x => "id" in x).length, 1);
    assert.equal(h.records.size, 1);
    assert.equal(h.objects.size, 1);
    assert.ok(h.objects.has(String(h.records.get(ID)?.r2_object_key)));
    assert.deepEqual(await h.actions.createOspeStationDraft(form()), { id: ID });
  });
  it("retains the single-create image after response loss", async () => {
    const h = harness(); h.state.insert = "ambiguous-commit";
    assert.ok("error" in await h.actions.createOspeStation(form()));
    assert.equal(h.records.size, 1);
    assert.ok(h.objects.has(String(h.records.get("single-id")?.r2_object_key)));
    assert.equal(h.events.filter(x => x.startsWith("delete:")).length, 0);
  });
  it("cleans single-create allocation on definitive rejection", async () => {
    const h = harness(); h.state.insert = "reject";
    assert.ok("error" in await h.actions.createOspeStation(form()));
    assert.equal(h.records.size, 0);
    assert.equal(h.objects.size, 0);
  });
  it("preserves original single create redirect and rejects cross-year replacement", async () => {
    const h = harness();
    await assert.rejects(h.actions.createOspeStation(form()), /redirect:\/admin\/ospe-stations\/single-id/);
    assert.equal(h.records.get("single-id")?.status, "published");
    h.events.length = 0;
    h.state.subjectYear = "other";
    assert.ok("error" in await h.actions.updateOspeStation("single-id", form()));
    assert.deepEqual(sideEffects(h), []);
  });
});

describe("C3 replay identity is proven by stored bytes, bounded and uncertainty-safe", () => {
  async function created() {
    const h = harness();
    await h.actions.createOspeStationDraft(form());
    const key = String(h.records.get(ID)?.r2_object_key);
    h.events.length = 0;
    return { h, key };
  }
  it("identical bytes replay succeeds with no allocation, upload or delete", async () => {
    const { h } = await created();
    assert.deepEqual(await h.actions.createOspeStationDraft(form()), { id: ID });
    assert.deepEqual(sideEffects(h), []);
    assert.equal(h.events.filter(x => x.startsWith("get:")).length, 1);
  });
  it("same size but different bytes is reported as different details", async () => {
    const { h } = await created();
    const r = await h.actions.createOspeStationDraft(form({ image: new File(["test-imagX"], "t.webp", { type: "image/webp" }) }));
    assert.deepEqual(r, { error: "This import ID already exists with different details. Check the station list." });
    assert.deepEqual(sideEffects(h), []);
  });
  for (const stream of ["clength", "oversize", "throw", "status500", "error"]) {
    it(`never reports success when the stored image read is uncertain (${stream})`, async () => {
      const { h } = await created();
      h.state.stream = stream;
      const r = await h.actions.createOspeStationDraft(form());
      assert.deepEqual(r, { error: "Could not verify this import ID. Retry the same row after checking access." });
      assert.deepEqual(sideEffects(h), []);
    });
  }
  it("a missing stored object is unverified, not success", async () => {
    const { h, key } = await created();
    h.objects.delete(key);
    assert.ok("error" in await h.actions.createOspeStationDraft(form()));
    assert.deepEqual(sideEffects(h), []);
  });
  it("row changed during the read (new revision, replaced key, deleted) is unverified", async () => {
    const mutations: Array<(h: Harness) => void> = [
      (h) => h.records.set(ID, { ...h.records.get(ID), updated_at: "2026-12-01T09:09:09.000009+00:00" }),
      (h) => h.records.set(ID, { ...h.records.get(ID), r2_object_key: "study-content/test/admin/other" }),
      (h) => h.records.set(ID, { ...h.records.get(ID), deleted_at: "2026-12-01T00:00:00Z" }),
    ];
    for (const mutate of mutations) {
      const { h } = await created();
      h.hooks.onGet = () => mutate(h);
      assert.ok("error" in await h.actions.createOspeStationDraft(form()));
      assert.deepEqual(sideEffects(h), []);
    }
  });
});

describe("D1 compare-and-swap replacement (updated_at token, no private columns)", () => {
  async function seeded() {
    const h = harness();
    await h.actions.createOspeStationDraft(form());
    h.events.length = 0;
    return { h, oldKey: String(h.records.get(ID)?.r2_object_key) };
  }
  it("replaces the image, retains the old object and logs it server-side", async () => {
    const { h, oldKey } = await seeded();
    assert.deepEqual(await h.actions.updateOspeStation(ID, form()), {});
    const newKey = String(h.records.get(ID)?.r2_object_key);
    assert.notEqual(newKey, oldKey);
    assert.deepEqual(keysOf(h).sort(), [oldKey, newKey].sort());
    assert.equal(h.events.filter(x => x.startsWith("delete:")).length, 0);
    assert.ok(h.logs.some(l => l.includes("replaced_image_retained") && l.includes(ID) && l.includes(oldKey)));
  });
  it("two concurrent writers loaded the same token: winner commits, loser discards only its own key", async () => {
    const { h, oldKey } = await seeded();
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h.hooks.beforeUpdate = async () => { if (++arrived === 2) release(); await gate; };
    const results = await Promise.all([
      h.actions.updateOspeStation(ID, form({ title: "A" })),
      h.actions.updateOspeStation(ID, form({ title: "B" })),
    ]);
    assert.equal(results.filter(r => !r.error).length, 1, "exactly one winner");
    assert.equal(results.filter(r => r.error === CHANGED).length, 1, "loser told to reload");
    const winnerKey = String(h.records.get(ID)?.r2_object_key);
    assert.notEqual(winnerKey, oldKey);
    // winner key present and referenced; loser key absent; old key retained by both writers.
    assert.deepEqual(keysOf(h).sort(), [oldKey, winnerKey].sort());
    const loserKey = h.events.filter(x => x.startsWith("allocate:")).map(x => x.slice(9)).find(k => k !== winnerKey);
    assert.ok(loserKey && !h.objects.has(loserKey));
    assert.deepEqual(h.events.filter(x => x.startsWith("delete:")), ["delete:" + loserKey]);
    assert.ok(["A", "B"].includes(String(h.records.get(ID)?.title)));
  });
  it("metadata-only edit after a concurrent replacement is rejected and never restores a stale key", async () => {
    const { h, oldKey } = await seeded();
    const currentKey = "study-content/test/admin/concurrent-replacement";
    h.hooks.beforeUpdate = (id) => {
      h.hooks.beforeUpdate = undefined;
      h.records.set(id, { ...h.records.get(id), r2_object_key: currentKey, r2_content_type: "image/png",
        r2_byte_size: 42, updated_at: "2026-12-01T05:05:05.000005+00:00" });
      h.objects.set(currentKey, bytes("x")); h.objects.delete(oldKey);
    };
    const fd = form({ title: "Metadata edited" });
    fd.delete("image");
    assert.deepEqual(await h.actions.updateOspeStation(ID, fd), { error: CHANGED });
    assert.equal(h.records.get(ID)?.title, "Station");
    assert.equal(h.records.get(ID)?.r2_object_key, currentKey);
    assert.deepEqual(keysOf(h), [currentKey]);
  });
  it("metadata-only edit succeeds when nothing changed and never touches storage", async () => {
    const { h, oldKey } = await seeded();
    const fd = form({ title: "Renamed" }); fd.delete("image");
    assert.deepEqual(await h.actions.updateOspeStation(ID, fd), {});
    assert.equal(h.records.get(ID)?.title, "Renamed");
    assert.equal(h.records.get(ID)?.r2_object_key, oldKey);
    assert.deepEqual(h.events.filter(x => /^(allocate|put|delete):/.test(x)), []);
  });
  it("definite zero rows discards only the new key and keeps the old image", async () => {
    const { h, oldKey } = await seeded();
    h.state.update = "zero-row";
    assert.deepEqual(await h.actions.updateOspeStation(ID, form()), { error: CHANGED });
    assert.equal(h.records.get(ID)?.r2_object_key, oldKey);
    assert.deepEqual(keysOf(h), [oldKey]);
  });
  it("definitively rejected replacement discards only the new key", async () => {
    const { h, oldKey } = await seeded();
    h.state.update = "reject";
    assert.ok((await h.actions.updateOspeStation(ID, form())).error);
    assert.deepEqual(keysOf(h), [oldKey]);
    assert.equal(h.records.get(ID)?.r2_object_key, oldKey);
  });
  it("unknown outcomes retain every image and log the new key", async () => {
    for (const update of ["ambiguous-commit", "ambiguous-no-commit", "throw-commit", "throw-no-commit"]) {
      const { h, oldKey } = await seeded();
      h.state.update = update;
      assert.deepEqual(await h.actions.updateOspeStation(ID, form()), { error: UNCONFIRMED }, update);
      assert.equal(h.events.filter(x => x.startsWith("delete:")).length, 0, update);
      assert.equal(h.objects.size, 2, update);
      assert.ok(h.objects.has(oldKey), update);
      assert.ok(h.logs.some(l => l.includes("update_outcome_unknown_key_retained") && l.includes(ID)), update);
    }
  });
  it("readback that does not show the new key is not confirmed and retains everything", async () => {
    const { h, oldKey } = await seeded();
    h.hooks.afterUpdate = (id) => {
      h.records.set(id, { ...h.records.get(id), r2_object_key: "study-content/test/admin/third-writer" });
    };
    assert.deepEqual(await h.actions.updateOspeStation(ID, form()), { error: UNCONFIRMED });
    assert.equal(h.objects.size, 2);
    assert.ok(h.objects.has(oldKey));
    assert.equal(h.events.filter(x => x.startsWith("delete:")).length, 0);
  });
  it("a key also attached to a second row through raw DML is never deleted by the action", async () => {
    const { h, oldKey } = await seeded();
    h.hooks.beforeUpdate = () => {
      h.hooks.beforeUpdate = undefined;
      // Another admin reattaches the not-yet-committed new key to a second row, then our CAS loses.
      const newKey = [...h.objects.keys()].find(k => k !== oldKey)!;
      h.records.set("other-row", { id: "other-row", r2_object_key: newKey });
      h.state.update = "zero-row";
    };
    assert.deepEqual(await h.actions.updateOspeStation(ID, form()), { error: CHANGED });
    assert.equal(h.objects.size, 2, "discard refused by the reference guard; nothing deleted");
    assert.equal(h.events.filter(x => x.startsWith("delete:")).length, 0);
  });
  it("never mutates a soft-deleted station", async () => {
    const { h, oldKey } = await seeded();
    h.records.set(ID, { ...h.records.get(ID), deleted_at: "2026-12-01T00:00:00Z" });
    assert.deepEqual(await h.actions.updateOspeStation(ID, form({ title: "Edited deleted" })), { error: CHANGED });
    assert.equal(h.records.get(ID)?.title, "Station");
    assert.deepEqual(keysOf(h), [oldKey]);
  });
});

describe("D4 status updates never succeed silently", () => {
  it("updates an active station", async () => {
    const h = harness(); await h.actions.createOspeStationDraft(form());
    assert.deepEqual(await h.actions.setOspeStationStatus(ID, "published"), {});
    assert.equal(h.records.get(ID)?.status, "published");
  });
  it("zero rows (unknown id, other class, hidden) is an error", async () => {
    const h = harness();
    assert.ok((await h.actions.setOspeStationStatus("00000000-0000-0000-0000-000000000000", "published")).error);
  });
  it("soft-deleted stations are not mutated and report an error", async () => {
    const h = harness(); await h.actions.createOspeStationDraft(form());
    h.records.set(ID, { ...h.records.get(ID), deleted_at: "2026-12-01T00:00:00Z" });
    assert.ok((await h.actions.setOspeStationStatus(ID, "published")).error);
    assert.equal(h.records.get(ID)?.status, "draft");
  });
});

describe("bounded replay verifier", () => {
  const body = bytes("0123456789");
  const digest = sha256Hex(body);
  const run = (extra: Partial<Parameters<typeof verifyStoredOspeImageBytes>[0]> = {}) => verifyStoredOspeImageBytes({
    fetchStream: async () => new Response(body as BodyInit, { status: 200 }), key: "k", expectedSize: 10, expectedSha256: digest,
    maxBytes: OSPE_STATION_IMAGE_MAX_BYTES, ...extra,
  });
  it("matches identical bytes, flags different bytes", async () => {
    assert.equal(await run(), "match");
    assert.equal(await run({ expectedSha256: sha256Hex(bytes("0123456780")) }), "mismatch");
  });
  it("is unverified for size cap, content-length mismatch, short/long body, non-200 and throws", async () => {
    assert.equal(await run({ expectedSize: OSPE_STATION_IMAGE_MAX_BYTES + 1 }), "unverified");
    assert.equal(await run({ expectedSize: 0 }), "unverified");
    assert.equal(await run({ expectedSize: 9 }), "unverified");
    assert.equal(await run({ expectedSize: 11 }), "unverified");
    assert.equal(await run({ fetchStream: async () => new Response(body as BodyInit, { status: 200, headers: { "content-length": "11" } }) }), "unverified");
    assert.equal(await run({ fetchStream: async () => new Response(body as BodyInit, { status: 206 }) }), "unverified");
    assert.equal(await run({ fetchStream: async () => ({ error: "x" }) }), "unverified");
    assert.equal(await run({ fetchStream: async () => { throw new Error("boom"); } }), "unverified");
  });
  it("aborts a stream that exceeds the declared size without reading on", async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(new Uint8Array(4)); if (pulled > 100) c.close(); } });
    assert.equal(await run({ fetchStream: async () => new Response(stream, { status: 200 }) }), "unverified");
    assert.ok(pulled < 100, "stopped reading soon after the size cap");
  });
  it("times out a stalled fetch and a stalled body", async () => {
    const started = Date.now();
    assert.equal(await run({
      timeoutMs: 30,
      fetchStream: ({ signal }) => new Promise((_res, rej) => signal.addEventListener("abort", () => rej(new Error("aborted")))),
    }), "unverified");
    assert.equal(await run({
      timeoutMs: 30,
      fetchStream: async ({ signal }) => new Response(new ReadableStream({ start(c) { signal.addEventListener("abort", () => c.error(new Error("aborted"))); } }), { status: 200 }),
    }), "unverified");
    assert.ok(Date.now() - started < 3000);
  });
});
