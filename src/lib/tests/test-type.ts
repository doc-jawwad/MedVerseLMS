/**
 * Pure test-type helpers (formal / mock). No I/O, no "use server" — safe for
 * unit tests and for both client and server code. docs/test-rules.md
 * "Test type (formal / mock)".
 */
export type TestType = "formal" | "mock";

export const TEST_TYPES: readonly TestType[] = ["formal", "mock"] as const;

export function isTestType(value: unknown): value is TestType {
  return value === "formal" || value === "mock";
}

/**
 * Allowlist parse of the `?type=` create-URL parameter. Only the exact string
 * "mock" selects Mock; anything else (missing, junk, wrong case, arrays)
 * is Formal — the generic Tests create default.
 */
export function parseRequestedTestType(raw: unknown): TestType {
  return raw === "mock" ? "mock" : "formal";
}

/** Create link for the admin Tests list, preserving the active type filter. */
export function adminCreateTestHref(typeFilter: string | null | undefined): string {
  if (typeFilter === "mock") return "/admin/tests/new?type=mock";
  if (typeFilter === "formal") return "/admin/tests/new?type=formal";
  return "/admin/tests/new";
}

/**
 * `next` handed to the admin class picker for /admin/tests/new. Carries only
 * an exact "mock" / "formal" type; every other value yields the bare route.
 */
export function adminNewTestNext(rawType: unknown): string {
  if (rawType === "mock") return "/admin/tests/new?type=mock";
  if (rawType === "formal") return "/admin/tests/new?type=formal";
  return "/admin/tests/new";
}
