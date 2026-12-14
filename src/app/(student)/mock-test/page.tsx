import Link from "next/link";
import { requireUser } from "@/lib/auth/require-user";
import { createClient } from "@/lib/supabase/server";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SectionLock } from "@/components/subscription/section-lock";
import { getStudentHasLiveSubscription } from "@/lib/subscriptions/student-live-access";
import { studentHasPaidLmsSections } from "@/lib/subscriptions/student-section-access";
import {
  deriveMockRowAction,
  groupMockTests,
  normalizeMockTestRow,
} from "@/lib/tests/mock-test-groups";

export const metadata = { title: "Mock Tests — MedVerse" };

const attemptVariant: Record<string, "default" | "secondary" | "outline"> = {
  submitted: "default",
  in_progress: "secondary",
};

export default async function MockTestPage() {
  const supabase = await createClient();

  // Auth check — student must be signed in. Paid-section gate is in-page
  // (proxy is optimistic only; RPC/entitlement remain authoritative to start).
  const { userId } = await requireUser();

  const hasLiveAccess = await getStudentHasLiveSubscription();
  if (!studentHasPaidLmsSections(hasLiveAccess)) {
    return (
      <SectionLock
        title="Mock Tests"
        description="Mock Tests unlock with a live subscription. Practice assessments stay unavailable on the free plan."
      />
    );
  }

  const { data, error } = await supabase.rpc("list_student_mock_tests");

  if (error) {
    return (
      <div className="py-16 text-center text-sm text-muted-foreground">
        Could not load mock tests. Please try again later.
      </div>
    );
  }

  // Fail-closed normalisation: a row without `content_allowed` (old RPC shape)
  // is Locked, never Start.
  const tests = ((data ?? []) as Record<string, unknown>[]).map(
    normalizeMockTestRow
  );

  // Caller's own active enrollment year (labels only). No redirect: this route
  // keeps requireUser() semantics (grant-only students have no enrollment).
  const { data: enr } = await supabase
    .from("enrollments")
    .select("years(year_number)")
    .eq("student_id", userId)
    .eq("status", "active")
    .maybeSingle();
  const enrYears = enr?.years as unknown as { year_number: number } | null;
  const currentYearNumber = enrYears?.year_number ?? null;

  const groups = groupMockTests(tests, currentYearNumber);
  // eslint-disable-next-line react-hooks/purity -- RSC renders once per request
  const nowMs = Date.now();

  return (
    <div className="grid gap-8 px-4 py-8 sm:px-6">
      <div>
        <p className="text-[11px] font-semibold tracking-[0.16em] text-primary uppercase">
          Self-assessment
        </p>
        <h1 className="font-heading text-3xl font-bold text-[var(--student-ink)]">
          Mock Tests
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Self-assessment tests — no competitive ranking; availability follows each test's window when one is set.
        </p>
      </div>

      {tests.length === 0 && (
        <div className="rounded-xl border bg-card p-10 text-center">
          <p className="text-sm text-muted-foreground">
            No mock tests are available for your class yet.
          </p>
        </div>
      )}

      {groups.map((group) => (
        <div
          key={group.key}
          className="grid gap-3"
          data-testid="mock-group"
          data-group-key={group.key}
        >
          <h2 className="font-semibold text-lg text-[var(--student-ink)]">
            {group.label}
          </h2>
          <div className="grid gap-2">
            {group.tests.map((t) => {
              const action = deriveMockRowAction(t, nowMs);
              return (
                <div
                  key={t.test_id}
                  data-testid={`mock-row-${t.test_id}`}
                  className="flex items-center justify-between rounded-xl border bg-card px-4 py-3"
                >
                  <div className="grid gap-0.5">
                    <p className="font-medium text-sm">{t.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {t.duration_minutes} min · {t.question_count} questions
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    {t.my_attempt_state && (
                      <Badge variant={attemptVariant[t.my_attempt_state] ?? "outline"}>
                        {t.my_attempt_state}
                      </Badge>
                    )}
                    {action.href ? (
                      <Button asChild size="sm">
                        <Link
                          href={action.href}
                          data-testid={`mock-action-${action.kind}`}
                        >
                          {action.label}
                        </Link>
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled
                        data-testid={`mock-action-${action.kind}`}
                      >
                        {action.label}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
