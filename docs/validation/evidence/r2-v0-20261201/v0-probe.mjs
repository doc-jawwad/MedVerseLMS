// V0: disposable authenticated PostgREST probe. No product code. Synthetic data only.
import { createRequire } from "node:module";
import crypto from "node:crypto";
import fs from "node:fs";
const REPO = "D:/Vibe Coding/SaaS/MedVerse-LMS-r2/";
const require = createRequire(REPO + "package.json");
const { PostgrestClient } = require("@supabase/postgrest-js");
const createClient = (u, t) => new PostgrestClient(u, { headers: { Authorization: `Bearer ${t}`, apikey: t } });
const { Client } = require("pg");

const SECRET = "r2v0-disposable-jwt-secret-0123456789abcdef";
const URL_ = "http://127.0.0.1:55300";
const fx = JSON.parse(fs.readFileSync(process.argv[2], "utf8").trim().split("\n").join(" "));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jwt(sub, role = "authenticated") {
  const h = b64({ alg: "HS256", typ: "JWT" });
  const p = b64({ sub, role, aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 });
  const s = crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${s}`;
}
const cl = (sub) => createClient(URL_, jwt(sub));
const _unused = (sub) =>
  createClient(URL_, jwt(sub), { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: {} } });
const pg = new Client({ connectionString: "postgresql://supabase_admin:postgres@127.0.0.1:55433/postgres" });
await pg.connect();

const out = [];
const rec = (k, v) => { out.push([k, v]); console.log(k.padEnd(52), JSON.stringify(v)); };

async function mk(opts = {}) {
  const key = `study-content/v0/${crypto.randomUUID()}`;
  const { rows } = await pg.query(
    `insert into public.ospe_stations(title,answer,year_id,subject_id,status,r2_object_key,r2_content_type,r2_byte_size,created_by,deleted_at,purge_after)
     values ('V0 st','ans',$1,$2,'draft',$3,'image/png',10,$4,$5,$6) returning id,updated_at`,
    [opts.year ?? fx.y1, opts.subj ?? fx.s1, key, fx.a_ok, opts.deleted ? new Date() : null, opts.deleted ? new Date(Date.now() + 864e5) : null]);
  return { id: rows[0].id, key };
}

const ok = cl(fx.a_ok);
const noClass = cl(fx.a_no);
const noPerm = cl(fx.a_none);
const rpcRow = async (c, id) => c.rpc("get_ospe_station_for_admin", { p_station_id: id });

// ---- (a) private column ACL: 42501 on .select("id,r2_object_key")
{
  const s = await mk();
  const r = await ok.from("ospe_stations").update({ title: "t-a" }).eq("id", s.id).select("id,r2_object_key").maybeSingle();
  rec("a1 update returning r2_object_key", { status: r.status, code: r.error?.code, msg: r.error?.message, data: r.data });
  const g = await pg.query("select title from public.ospe_stations where id=$1", [s.id]);
  rec("a1b row mutated despite error?", g.rows[0].title);
  const r2 = await ok.from("ospe_stations").select("id,r2_object_key").eq("id", s.id).maybeSingle();
  rec("a2 select r2_object_key", { code: r2.error?.code });
  const r3 = await ok.from("ospe_stations").update({ title: "t-a2" }).eq("id", s.id).select("id,updated_at").maybeSingle();
  rec("a3 update returning id,updated_at", { status: r3.status, err: r3.error?.code ?? null, data: r3.data });
  const r4 = await ok.from("ospe_stations").update({ title: "t-a3" }).eq("id", s.id).eq("r2_object_key", s.key).select("id,updated_at").maybeSingle();
  rec("a4 filter on r2_object_key", { code: r4.error?.code, msg: r4.error?.message });
}

// ---- (b) updated_at round trip
{
  const s = await mk();
  const g = await rpcRow(ok, s.id);
  const tok = g.data.updated_at;
  rec("b1 rpc updated_at string", { tok, type: typeof tok });
  const dbtxt = await pg.query("select to_char(updated_at at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US') t from public.ospe_stations where id=$1", [s.id]);
  rec("b1b db microsecond text", dbtxt.rows[0].t);
  const u = await ok.from("ospe_stations").update({ title: "t-b" }).eq("id", s.id).eq("updated_at", tok).select("id,updated_at").maybeSingle();
  rec("b2 CAS update with exact token", { err: u.error?.code ?? null, row: u.data, changed: u.data?.updated_at !== tok });
  const g2 = await rpcRow(ok, s.id);
  rec("b3 rpc token after = returned token (preserved string)", { same: g2.data.updated_at === u.data?.updated_at, tok2: g2.data.updated_at });
  const stale = await ok.from("ospe_stations").update({ title: "t-b2" }).eq("id", s.id).eq("updated_at", tok).select("id,updated_at").maybeSingle();
  rec("b4 stale token", { status: stale.status, err: stale.error, data: stale.data });
  // lossy JS conversion check
  const lossy = new Date(tok).toISOString();
  const lq = await ok.from("ospe_stations").update({ title: "t-b3" }).eq("id", s.id).eq("updated_at", lossy).select("id").maybeSingle();
  rec("b5 lossy Date(tok).toISOString() token (ms) matches?", { lossy, matched: !!lq.data });
  // '+' encoding
  rec("b6 token contains '+' or Z", { plus: tok.includes("+"), z: tok.endsWith("Z") });
}

// ---- (c) zero-row semantics: raw HTTP + supabase-js
{
  const s = await mk();
  const t = jwt(fx.a_ok);
  const g = await rpcRow(ok, s.id);
  const stale = "2001-01-01T00:00:00.000000+00:00";
  const url = `${URL_}/ospe_stations?id=eq.${s.id}&updated_at=eq.${encodeURIComponent(stale)}&select=id,updated_at`;
  const raw = await fetch(url, { method: "PATCH", headers: { authorization: `Bearer ${t}`, apikey: t, "content-type": "application/json", prefer: "return=representation" }, body: JSON.stringify({ title: "zz" }) });
  rec("c1 raw PATCH zero rows", { status: raw.status, body: await raw.text() });
  const raw2 = await fetch(url, { method: "PATCH", headers: { authorization: `Bearer ${t}`, apikey: t, "content-type": "application/json", prefer: "return=representation", accept: "application/vnd.pgrst.object+json" }, body: JSON.stringify({ title: "zz" }) });
  rec("c2 raw PATCH zero rows object+json", { status: raw2.status, body: await raw2.text() });
  const m = await ok.from("ospe_stations").update({ title: "zz" }).eq("id", s.id).eq("updated_at", stale).select("id,updated_at").maybeSingle();
  rec("c3 supabase-js maybeSingle zero rows", { status: m.status, error: m.error, data: m.data });
  const ms = await ok.from("ospe_stations").update({ title: "zz" }).eq("id", s.id).eq("updated_at", stale).select("id");
  rec("c4 supabase-js array zero rows", { status: ms.status, error: ms.error, data: ms.data });
  const mutated = await pg.query("select title from public.ospe_stations where id=$1", [s.id]);
  rec("c5 row untouched after zero-row", mutated.rows[0].title);
  const st = await ok.from("ospe_stations").update({ status: "published" }).eq("id", "00000000-0000-0000-0000-000000000000").select("id").maybeSingle();
  rec("c6 status update nonexistent id (D4 shape)", { status: st.status, error: st.error, data: st.data });
}

// ---- (d) other-class / no-permission / soft-deleted
{
  const s = await mk();
  const g = await rpcRow(ok, s.id);
  const tok = g.data.updated_at;
  const rc = await rpcRow(noClass, s.id);
  rec("d1 rpc unassigned-class admin", { code: rc.error?.code, msg: rc.error?.message });
  const up = await noClass.from("ospe_stations").update({ title: "hack" }).eq("id", s.id).eq("updated_at", tok).select("id,updated_at").maybeSingle();
  rec("d2 update by unassigned-class admin", { status: up.status, err: up.error, data: up.data });
  const rp = await rpcRow(noPerm, s.id);
  rec("d3 rpc no manage_materials", { code: rp.error?.code, msg: rp.error?.message });
  const up2 = await noPerm.from("ospe_stations").update({ title: "hack" }).eq("id", s.id).eq("updated_at", tok).select("id,updated_at").maybeSingle();
  rec("d4 update no manage_materials", { status: up2.status, err: up2.error, data: up2.data });
  const anon = createClient(URL_, jwt(fx.a_ok, "anon"));
  const ua = await anon.from("ospe_stations").update({ title: "hack" }).eq("id", s.id).select("id").maybeSingle();
  rec("d5 anon-role update", { status: ua.status, err: ua.error?.code, data: ua.data });
  const t = await pg.query("select title from public.ospe_stations where id=$1", [s.id]);
  rec("d6 title unchanged by denied writers", t.rows[0].title);

  // soft-deleted
  const del = await mk({ deleted: true });
  const gd = await rpcRow(ok, del.id);
  rec("d7 rpc on soft-deleted row", { err: gd.error?.code ?? null, hasDeletedAt: gd.data ? "deleted_at" in gd.data : null, keyKnown: gd.data?.r2_object_key === del.key });
  const ud = await ok.from("ospe_stations").update({ title: "mutated-deleted" }).eq("id", del.id).select("id,updated_at").maybeSingle();
  rec("d8 update soft-deleted WITHOUT deleted_at filter", { status: ud.status, err: ud.error?.code ?? null, data: ud.data });
  const del2 = await mk({ deleted: true });
  const ud2 = await ok.from("ospe_stations").update({ title: "mutated-deleted" }).eq("id", del2.id).is("deleted_at", null).select("id,updated_at").maybeSingle();
  rec("d9 update soft-deleted WITH .is(deleted_at,null)", { status: ud2.status, err: ud2.error?.code ?? null, data: ud2.data });
  const sd = await ok.from("ospe_stations").update({ status: "published" }).eq("id", del2.id).is("deleted_at", null).select("id").maybeSingle();
  rec("d10 status update soft-deleted WITH filter", { err: sd.error?.code ?? null, data: sd.data });
  const sd0 = await mk({ deleted: true });
  const sd1 = await ok.from("ospe_stations").update({ status: "published" }).eq("id", sd0.id).select("id").maybeSingle();
  rec("d11 status update soft-deleted WITHOUT filter", { err: sd1.error?.code ?? null, data: sd1.data });
  const act = await ok.from("ospe_stations").select("id,deleted_at,updated_at").eq("id", del2.id).maybeSingle();
  rec("d12 active/deleted readback via granted cols", act.data);
  // key swapped to a column value without SELECT: confirm via RPC after update
  const s3 = await mk();
  const g3 = await rpcRow(ok, s3.id);
  const newKey = `study-content/v0/${crypto.randomUUID()}`;
  const u3 = await ok.from("ospe_stations").update({ r2_object_key: newKey, r2_content_type: "image/png", r2_byte_size: 11 }).eq("id", s3.id).eq("updated_at", g3.data.updated_at).is("deleted_at", null).select("id,updated_at").maybeSingle();
  const g4 = await rpcRow(ok, s3.id);
  rec("d13 key replace via CAS + RPC readback", { upd: !!u3.data, err: u3.error?.code ?? null, keyMatches: g4.data?.r2_object_key === newKey, tokenMatches: g4.data?.updated_at === u3.data?.updated_at });
}

// ---- (e) real concurrency: two independent clients, same loaded token, both blocked on a row lock
async function race(label, n) {
  let winners = 0, losers = 0, other = 0;
  for (let i = 0; i < n; i++) {
    const s = await mk();
    const a = cl(fx.a_ok), b = cl(fx.a_ok);
    const g = await rpcRow(a, s.id); const tok = g.data.updated_at;
    const g2 = await rpcRow(b, s.id);
    if (g2.data.updated_at !== tok) throw new Error("tokens differ");
    const keyA = `study-content/v0/${crypto.randomUUID()}`, keyB = `study-content/v0/${crypto.randomUUID()}`;
    const locker = new Client({ connectionString: "postgresql://supabase_admin:postgres@127.0.0.1:55433/postgres" });
    await locker.connect(); await locker.query("begin"); await locker.query("select 1 from public.ospe_stations where id=$1 for update", [s.id]);
    const run = (c, key, tag) => c.from("ospe_stations").update({ title: tag, r2_object_key: key, r2_content_type: "image/png", r2_byte_size: 12 }).eq("id", s.id).eq("updated_at", tok).is("deleted_at", null).select("id,updated_at").maybeSingle();
    const pa = run(a, keyA, "A"), pb = run(b, keyB, "B");
    await new Promise((r) => setTimeout(r, 400)); // both in flight, blocked on lock
    await locker.query("commit"); await locker.end();
    const [ra, rb] = await Promise.all([pa, pb]);
    const res = [ra, rb].map((r) => (r.error ? "err:" + r.error.code : r.data ? "win" : "null"));
    const final = await pg.query("select title,r2_object_key from public.ospe_stations where id=$1", [s.id]);
    const w = res.filter((x) => x === "win").length;
    if (w === 1) winners++; else other++;
    if (i === 0) rec(`e1 ${label} sample`, { res, finalTitle: final.rows[0].title, finalKeyIsWinner: final.rows[0].r2_object_key === (res[0] === "win" ? keyA : keyB) });
    losers += res.filter((x) => x === "null").length;
  }
  rec(`e2 ${label} summary`, { runs: n, exactlyOneWinner: winners, loserNullRows: losers, other });
}
await race("locked-overlap", 10);
// free-running parallel (no lock)
{
  let one = 0, bad = 0;
  for (let i = 0; i < 25; i++) {
    const s = await mk();
    const a = cl(fx.a_ok), b = cl(fx.a_ok);
    const tok = (await rpcRow(a, s.id)).data.updated_at; await rpcRow(b, s.id);
    const run = (c, tag) => c.from("ospe_stations").update({ title: tag }).eq("id", s.id).eq("updated_at", tok).select("id,updated_at").maybeSingle();
    const [ra, rb] = await Promise.all([run(a, "A"), run(b, "B")]);
    const w = [ra, rb].filter((r) => r.data).length;
    if (w === 1) one++; else bad++;
  }
  rec("e3 free-running parallel", { runs: 25, exactlyOneWinner: one, notOne: bad });
}
// metadata-only edit also protected (lost update)
{
  const s = await mk();
  const tok = (await rpcRow(ok, s.id)).data.updated_at;
  const w1 = await ok.from("ospe_stations").update({ title: "W1" }).eq("id", s.id).eq("updated_at", tok).select("id,updated_at").maybeSingle();
  const w2 = await ok.from("ospe_stations").update({ title: "W2" }).eq("id", s.id).eq("updated_at", tok).select("id,updated_at").maybeSingle();
  rec("e4 metadata-only lost-update prevented", { w1: !!w1.data, w2: !!w2.data });
}
await pg.end();
fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
