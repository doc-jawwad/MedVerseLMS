import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  adminCreateTestHref,
  adminNewTestNext,
  isTestType,
  parseRequestedTestType,
} from "../../src/lib/tests/test-type.ts";
import { adminClassRedirectTarget } from "../../src/lib/admin/class-redirect.ts";
import {
  buildCreateTestRow,
  type TestConfig,
} from "../../src/lib/tests/test-config-update.ts";
import {
  deriveMockRowAction,
  groupMockTests,
  normalizeMockTestRow,
  type MockTestRow,
} from "../../src/lib/tests/mock-test-groups.ts";

const Y3 = "33333333-3333-4333-8333-333333333333";
const Y2 = "22222222-2222-4222-8222-222222222222";

describe("U1 parseRequestedTestType", () => {
  it("only exact 'mock' selects mock", () => {
    assert.equal(parseRequestedTestType("mock"), "mock");
    for (const v of [undefined, "", "formal", "MOCK", "x", ["mock"], ["mock", "x"], null, 1]) {
      assert.equal(parseRequestedTestType(v), "formal", String(v));
    }
  });
  it("isTestType is a strict allowlist", () => {
    assert.ok(isTestType("formal") && isTestType("mock"));
    for (const v of [undefined, null, "", "Mock", "practice", 0]) assert.ok(!isTestType(v));
  });
});

describe("U2 admin create href + class-picker round trip", () => {
  it("list link carries the type filter", () => {
    assert.equal(adminCreateTestHref("mock"), "/admin/tests/new?type=mock");
    assert.equal(adminCreateTestHref("formal"), "/admin/tests/new?type=formal");
    assert.equal(adminCreateTestHref(null), "/admin/tests/new");
    assert.equal(adminCreateTestHref("junk"), "/admin/tests/new");
  });
  it("picker next carries only exact mock|formal", () => {
    assert.equal(adminNewTestNext("mock"), "/admin/tests/new?type=mock");
    assert.equal(adminNewTestNext("formal"), "/admin/tests/new?type=formal");
    assert.equal(adminNewTestNext("junk"), "/admin/tests/new");
    assert.equal(adminNewTestNext(["mock"]), "/admin/tests/new");
  });
  it("setAdminClassAction target preserves type for /admin/tests/new only", () => {
    assert.equal(
      adminClassRedirectTarget("/admin/tests/new?type=mock", Y3),
      `/admin/tests/new?type=mock&year=${Y3}`
    );
    assert.equal(
      adminClassRedirectTarget("/admin/tests/new?type=formal", Y3),
      `/admin/tests/new?type=formal&year=${Y3}`
    );
    // invalid type + arbitrary params are dropped
    assert.equal(
      adminClassRedirectTarget("/admin/tests/new?type=evil&foo=bar&year=zzz", Y3),
      `/admin/tests/new?year=${Y3}`
    );
    assert.equal(
      adminClassRedirectTarget("/admin/tests/new?foo=bar&type=mock", Y3),
      `/admin/tests/new?type=mock&year=${Y3}`
    );
    // other destinations never keep a query
    assert.equal(
      adminClassRedirectTarget("/admin/tests?type=mock", Y3),
      `/admin/tests?year=${Y3}`
    );
    assert.equal(
      adminClassRedirectTarget("/admin/tests/new/extra?type=mock", Y3),
      `/admin/tests/new/extra?year=${Y3}`
    );
    // non-admin destinations fall back
    assert.equal(
      adminClassRedirectTarget("https://evil.example/x?type=mock", Y3),
      `/admin/library?year=${Y3}`
    );
    assert.equal(adminClassRedirectTarget("/admin/tests/new", Y3), `/admin/tests/new?year=${Y3}`);
  });
});

describe("U3 createTest insert-row allowlist", () => {
  const base: TestConfig = {
    title: "T",
    year_id: Y2,
    subject_id: null,
    opens_at: null,
    closes_at: null,
    duration_minutes: 30,
    marks_per_question: 1,
    negative_mark: 0,
    shuffle_questions: true,
    shuffle_options: false,
    show_review: "after_close",
    min_questions: 1,
    max_attempts: 1,
    test_type: "mock",
    syllabus: "ignored",
  };
  it("accepts both types and overrides year/syllabus", () => {
    const m = buildCreateTestRow(base, Y3, null);
    assert.ok(!("error" in m));
    if (!("error" in m)) {
      assert.equal(m.test_type, "mock");
      assert.equal(m.year_id, Y3);
      assert.equal(m.syllabus, null);
    }
    const f = buildCreateTestRow({ ...base, test_type: "formal" }, Y3, null);
    assert.ok(!("error" in f));
  });
  it("rejects missing or invalid test_type (no silent DB default)", () => {
    const { test_type: _omit, ...rest } = base;
    void _omit;
    assert.ok("error" in buildCreateTestRow(rest, Y3, null));
    assert.ok("error" in buildCreateTestRow({ ...base, test_type: "practice" as never }, Y3, null));
    assert.ok("error" in buildCreateTestRow({ ...base, test_type: undefined as never }, Y3, null));
  });
  it("rejects non-allowlisted keys such as status", () => {
    assert.ok("error" in buildCreateTestRow({ ...base, status: "published" }, Y3, null));
  });
});

let n = 0;
function row(p: Partial<MockTestRow>): MockTestRow {
  n += 1;
  return {
    test_id: `t${n}`,
    title: `Test ${n}`,
    subject_id: null,
    subject_name: null,
    product_key: null,
    subject_sort_order: null,
    test_year_id: Y3,
    test_year_number: 3,
    status: "published",
    opens_at: null,
    closes_at: null,
    duration_minutes: 30,
    question_count: 10,
    my_attempt_state: null,
    content_allowed: true,
    ...p,
  };
}

describe("U4 groupMockTests", () => {
  it("orders Block/FY by BLOCK_PRODUCT_DEFS, then departmental by sort_order, then Mixed", () => {
    const rows = [
      row({}), // mixed
      row({ subject_id: "s-path", subject_name: "Pathology", subject_sort_order: 5 }),
      row({ subject_id: "s-anat", subject_name: "Anatomy", subject_sort_order: 2 }),
      row({ subject_id: "s-null", subject_name: "Aardvark", subject_sort_order: null }),
      row({ subject_id: "b8", subject_name: "Block 8 row", product_key: "block-8" }),
      row({ subject_id: "b7", subject_name: "Block 7 row", product_key: "block-7" }),
    ];
    const g = groupMockTests(rows, 3);
    assert.deepEqual(
      g.map((x) => x.label),
      ["Block 7", "Block 8", "Anatomy", "Pathology", "Aardvark", "Mixed"]
    );
    assert.deepEqual(g.map((x) => x.tier), [0, 0, 1, 1, 1, 2]);
  });
  it("keeps same product_key in different source years separate and labels cross-year", () => {
    const rows = [
      row({ subject_id: "b4a", product_key: "block-4", test_year_id: Y2, test_year_number: 2 }),
      row({ subject_id: "b4b", product_key: "block-4", test_year_id: Y3, test_year_number: 3 }),
    ];
    const g = groupMockTests(rows, 3);
    assert.equal(g.length, 2);
    assert.deepEqual(g.map((x) => x.label), ["Block 4 (Year 2)", "Block 4"]);
    // no active enrollment → every label carries the year
    const g2 = groupMockTests(rows, null);
    assert.deepEqual(g2.map((x) => x.label), ["Block 4 (Year 2)", "Block 4 (Year 3)"]);
  });
  it("keeps same-named departmental subjects and Mixed from different years separate", () => {
    const rows = [
      row({ subject_id: "p2", subject_name: "Pathology", test_year_id: Y2, test_year_number: 2 }),
      row({ subject_id: "p3", subject_name: "Pathology", test_year_id: Y3, test_year_number: 3 }),
      row({ test_year_id: Y2, test_year_number: 2 }),
      row({ test_year_id: Y3, test_year_number: 3 }),
    ];
    const g = groupMockTests(rows, 3);
    assert.deepEqual(g.map((x) => x.label), [
      "Pathology (Year 2)",
      "Pathology",
      "Mixed (Year 2)",
      "Mixed",
    ]);
  });
  it("preserves RPC order inside a group and never drops unknown product keys", () => {
    const a = row({ subject_id: "b7", product_key: "block-7" });
    const b = row({ subject_id: "b7", product_key: "block-7" });
    const unk = row({ subject_id: "zz", subject_name: "Future Prod", product_key: "block-99" });
    const g = groupMockTests([a, unk, b], 3);
    assert.equal(g[0].label, "Block 7");
    assert.deepEqual(g[0].tests.map((t) => t.test_id), [a.test_id, b.test_id]);
    assert.equal(g[1].label, "Future Prod");
    assert.equal(g.flatMap((x) => x.tests).length, 3);
  });
});

describe("U5 deriveMockRowAction", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  const past = "2026-12-01T00:00:00Z";
  const future = "2026-12-30T00:00:00Z";
  it("in_progress → Resume even when closed/expired/locked", () => {
    const a = deriveMockRowAction(
      row({ my_attempt_state: "in_progress", status: "closed", closes_at: past, content_allowed: false }),
      now
    );
    assert.equal(a.kind, "resume");
    assert.ok(a.href);
  });
  it("submitted → Review even when closed", () => {
    assert.equal(deriveMockRowAction(row({ my_attempt_state: "submitted", status: "closed" }), now).kind, "review");
  });
  it("closed / elapsed window → disabled Closed", () => {
    const a = deriveMockRowAction(row({ status: "closed" }), now);
    assert.equal(a.kind, "closed");
    assert.equal(a.href, null);
    assert.equal(deriveMockRowAction(row({ closes_at: past }), now).kind, "closed");
  });
  it("future opens_at → Not open yet", () => {
    const a = deriveMockRowAction(row({ opens_at: future, closes_at: "2027-01-30T00:00:00Z" }), now);
    assert.equal(a.kind, "not_open");
    assert.equal(a.href, null);
  });
  it("content restriction → Locked with no link", () => {
    const a = deriveMockRowAction(row({ content_allowed: false }), now);
    assert.equal(a.kind, "locked");
    assert.equal(a.href, null);
  });
  it("NULL window and in-window → Start (year-round)", () => {
    assert.equal(deriveMockRowAction(row({}), now).kind, "start");
    assert.equal(deriveMockRowAction(row({ opens_at: past, closes_at: future }), now).kind, "start");
  });
  it("old-shape RPC row without content_allowed fails closed (Locked, never Start)", () => {
    const r = normalizeMockTestRow({
      test_id: "x", title: "t", subject_id: "s", subject_name: "n", product_key: null,
      status: "published", duration_minutes: 10, question_count: 3, my_attempt_state: null,
    });
    assert.equal(r.content_allowed, false);
    assert.equal(deriveMockRowAction(r, now).kind, "locked");
  });
});
