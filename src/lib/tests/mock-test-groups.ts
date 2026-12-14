/**
 * Pure presentation helpers for the student Mock Tests page. No I/O.
 * Catalog membership is decided in Postgres (list_student_mock_tests →
 * can_view_test); everything here is grouping/labels only and never widens
 * or narrows what the RPC returned. docs/test-rules.md "Test type".
 */
import {
  BLOCK_PRODUCT_DEFS,
  findBlockProduct,
} from "../academic-tree/product-structure.ts";

export type MockTestRow = {
  test_id: string;
  title: string;
  subject_id: string | null;
  subject_name: string | null;
  product_key: string | null;
  subject_sort_order: number | null;
  test_year_id: string;
  test_year_number: number;
  status: string;
  opens_at: string | null;
  closes_at: string | null;
  duration_minutes: number;
  question_count: number;
  my_attempt_state: string | null;
  /** can_access_test — UX hint only. Fail-closed: anything but `true` is false. */
  content_allowed: boolean;
};

/** Coerce an RPC row; a missing/old-shape `content_allowed` becomes false, never true. */
export function normalizeMockTestRow(raw: Record<string, unknown>): MockTestRow {
  return {
    test_id: String(raw.test_id),
    title: String(raw.title ?? ""),
    subject_id: (raw.subject_id as string | null) ?? null,
    subject_name: (raw.subject_name as string | null) ?? null,
    product_key: (raw.product_key as string | null) ?? null,
    subject_sort_order:
      raw.subject_sort_order == null ? null : Number(raw.subject_sort_order),
    test_year_id: String(raw.test_year_id ?? ""),
    test_year_number: Number(raw.test_year_number ?? 0),
    status: String(raw.status ?? ""),
    opens_at: (raw.opens_at as string | null) ?? null,
    closes_at: (raw.closes_at as string | null) ?? null,
    duration_minutes: Number(raw.duration_minutes ?? 0),
    question_count: Number(raw.question_count ?? 0),
    my_attempt_state: (raw.my_attempt_state as string | null) ?? null,
    content_allowed: raw.content_allowed === true,
  };
}

export const MOCK_MIXED_LABEL = "Mixed";

export type MockTestGroup = {
  key: string;
  label: string;
  /** 0 = Block / Final-Year product, 1 = departmental subject, 2 = Mixed. */
  tier: 0 | 1 | 2;
  tests: MockTestRow[];
};

function yearSuffix(
  testYearNumber: number,
  currentYearNumber: number | null
): string {
  return currentYearNumber === null || testYearNumber !== currentYearNumber
    ? ` (Year ${testYearNumber})`
    : "";
}

type Sortable = { group: MockTestGroup; a: number; b: number | null; c: string; year: number };

export function groupMockTests(
  rows: MockTestRow[],
  currentYearNumber: number | null
): MockTestGroup[] {
  const map = new Map<string, Sortable>();
  for (const r of rows) {
    let key: string;
    let label: string;
    let tier: 0 | 1 | 2;
    let a = 0;
    let b: number | null = null;
    let c = "";
    if (r.product_key) {
      tier = 0;
      key = `pk:${r.test_year_id}:${r.product_key}`;
      const def = findBlockProduct(r.product_key);
      label = def?.name ?? r.subject_name ?? r.product_key;
      a = def
        ? BLOCK_PRODUCT_DEFS.findIndex((d) => d.key === def.key)
        : BLOCK_PRODUCT_DEFS.length;
      c = label;
    } else if (r.subject_id) {
      tier = 1;
      key = `subj:${r.test_year_id}:${r.subject_id}`;
      label = r.subject_name ?? "Subject";
      b = r.subject_sort_order;
      c = label;
    } else {
      tier = 2;
      key = `mixed:${r.test_year_id}`;
      label = MOCK_MIXED_LABEL;
    }
    let entry = map.get(key);
    if (!entry) {
      entry = {
        group: {
          key,
          label: label + yearSuffix(r.test_year_number, currentYearNumber),
          tier,
          tests: [],
        },
        a,
        b,
        c,
        year: r.test_year_number,
      };
      map.set(key, entry);
    }
    entry.group.tests.push(r);
  }
  const cmpNullLast = (x: number | null, y: number | null) =>
    x === y ? 0 : x === null ? 1 : y === null ? -1 : x - y;
  return [...map.values()]
    .sort((x, y) => {
      if (x.group.tier !== y.group.tier) return x.group.tier - y.group.tier;
      if (x.group.tier === 0 && x.a !== y.a) return x.a - y.a;
      if (x.group.tier === 1) {
        const s = cmpNullLast(x.b, y.b);
        if (s !== 0) return s;
        const n = x.c.localeCompare(y.c);
        if (n !== 0) return n;
      }
      if (x.year !== y.year) return x.year - y.year;
      return x.group.key.localeCompare(y.group.key);
    })
    .map((e) => e.group);
}

export type MockRowActionKind =
  | "resume"
  | "review"
  | "closed"
  | "not_open"
  | "locked"
  | "start";

export type MockRowAction = {
  kind: MockRowActionKind;
  label: string;
  /** Only resume / review / start navigate to the attempt route. */
  href: string | null;
};

/**
 * Row state, UX only (start_attempt stays the authority). Order:
 * in-progress → Resume; submitted → Review; closed/expired → Closed;
 * future window → Not open yet; content restriction → Locked; else Start.
 * A NULL window is year-round (never "not open" / "closed" by time).
 */
export function deriveMockRowAction(row: MockTestRow, nowMs: number): MockRowAction {
  const href = `/tests/${row.test_id}/attempt`;
  if (row.my_attempt_state === "in_progress") {
    return { kind: "resume", label: "Resume", href };
  }
  if (row.my_attempt_state === "submitted") {
    return { kind: "review", label: "Review", href };
  }
  const closesMs = row.closes_at ? Date.parse(row.closes_at) : null;
  const opensMs = row.opens_at ? Date.parse(row.opens_at) : null;
  if (row.status === "closed" || (closesMs !== null && closesMs <= nowMs)) {
    return { kind: "closed", label: "Closed", href: null };
  }
  if (opensMs !== null && opensMs > nowMs) {
    return { kind: "not_open", label: "Not open yet", href: null };
  }
  if (!row.content_allowed) {
    return { kind: "locked", label: "Locked", href: null };
  }
  return { kind: "start", label: "Start", href };
}
