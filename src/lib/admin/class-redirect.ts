/**
 * Pure redirect-target builder for setAdminClassAction (no "use server" so it
 * can be unit-tested). Query parameters of `next` are dropped, with ONE
 * narrow exception: for the exact destination /admin/tests/new an exact
 * `type=mock|formal` is preserved so the Mock Tests create flow survives the
 * class-picker round trip. Arbitrary parameters are never preserved.
 */
export const ADMIN_NEW_TEST_PATH = "/admin/tests/new";

export function adminClassRedirectTarget(nextRaw: string, yearId: string): string {
  const qIndex = nextRaw.indexOf("?");
  const rawPath = qIndex === -1 ? nextRaw : nextRaw.slice(0, qIndex);
  const rawQuery = qIndex === -1 ? "" : nextRaw.slice(qIndex + 1);
  const path = rawPath.startsWith("/admin") ? rawPath : "/admin/library";
  const params = new URLSearchParams();
  if (path === ADMIN_NEW_TEST_PATH) {
    const type = new URLSearchParams(rawQuery).get("type");
    if (type === "mock" || type === "formal") params.set("type", type);
  }
  params.set("year", yearId);
  return `${path}?${params.toString()}`;
}
