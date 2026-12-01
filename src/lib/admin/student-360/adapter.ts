import "server-only";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  resolveAdminStudentContact,
  StudentContactAccessLostError,
} from "@/lib/admin/student-360/contact";
import { getAdminPermissionSet } from "@/lib/admin/admin-nav";
import {
  student360SectionsForPermissions,
  type AdminStudentDetail,
  type AdminStudentDetailPort,
  type AdminStudentSubscriptionSnapshot,
} from "@/lib/admin/student-360/types";
import { deriveClassLockState } from "@/lib/profile/class-lock";
import { toLeaderboardSafeIdentity } from "@/lib/profile/privacy";
import type { YearOption } from "@/lib/profile/types";
import type {
  PaymentHistoryItem,
  PracticePerformanceSummary,
  StudentAnalyticsStats,
  TestHistoryItem,
} from "@/lib/student-history/types";
import {
  pickLiveEnrollment,
  yearNameFromEnrollment,
} from "@/lib/admin/student-account-ui";
import { subscriptionIsLiveAt } from "@/lib/subscriptions/student-status";
import { avatarProxyUrl } from "@/lib/profile/avatar-url";
import {
  fetchAllPages,
  unavailableSections,
  student360ScopeAllowed,
} from "@/lib/admin/student-360/read-status";

type Supabase = Awaited<ReturnType<typeof createClient>>;

type AdminProfileRpc = {
  profile: {
    full_name: string;
    email: string;
    last_login_at: string | null;
    college_name: string | null;
    avatar_object_key: string | null;
    account_status: string | null;
  };
  enrollment: {
    status: string;
    year_id: string;
    year_name: string;
  } | null;
  performance: {
    tests_taken: number;
    average_percentage: number;
    highest_percentage: number;
    last_test_at: string | null;
  };
  subject_access: {
    subject_id: string;
    subject_name: string;
    practice_granted: boolean;
  }[];
};

/** Same aggregates as admin_student_profile.performance (submitted attempts). */
function computeAttemptStats(
  rows: { percentage: number | null; submitted_at: string | null }[]
): StudentAnalyticsStats {
  const pct = rows.map((r) => Number(r.percentage ?? 0));
  const sum = pct.reduce((a, b) => a + b, 0);
  const last = rows
    .map((r) => r.submitted_at)
    .filter((v): v is string => Boolean(v))
    .sort()
    .pop();
  return {
    tests_taken: rows.length,
    average_percentage:
      rows.length === 0 ? 0 : Math.round((sum / rows.length) * 100) / 100,
    highest_percentage: pct.length === 0 ? 0 : Math.max(...pct),
    last_test_at: last ?? null,
  };
}

export function createAdminStudentDetailAdapter(
  supabase?: Supabase
): AdminStudentDetailPort {
  async function client() {
    return supabase ?? (await createClient());
  }

  return {
    async listYears() {
      const sb = await client();
      const { data, error } = await sb.rpc("list_years");
      if (error) return { ok: false, error: error.message };
      return { ok: true, data: (data ?? []) as YearOption[] };
    },

    async getStudentDetail(studentId: string) {
      const sb = await client();
      const perms = await getAdminPermissionSet();
      const visible = student360SectionsForPermissions(perms);
      if (visible.length === 0) {
        return { ok: false, error: "permission_denied" };
      }
      // Explicitly gate every role before reading any target data. An empty
      // RLS result is not proof the target belongs to the caller's class.
      const scope = await sb.rpc("admin_can_read_student_class", {
        p_student_id: studentId,
      });
      if (!student360ScopeAllowed(scope)) {
        return { ok: false, error: "year_scope_denied" };
      }
      // Least privilege: biodata (and the admin_student_profile RPC, which
      // requires view_students) are used only when that permission is held.
      const canBiodata = visible.includes("biodata");
      const canStatus = visible.includes("account_status");
      const canClass = visible.includes("class");
      const needsAttemptStats = !canBiodata && visible.includes("analytics");
      // RLS: applications need review_subscription_applications, subscriptions
      // need manage_subscriptions. Never query a table the role cannot read
      // (RLS would return zero rows that look like "no subscription").
      const wantsFinance =
        visible.includes("subscription") || visible.includes("payment_history");
      const canReadApps =
        wantsFinance && perms.has("review_subscription_applications");
      const canReadSubs = wantsFinance && perms.has("manage_subscriptions");

      const [
        { data: rpcData, error: rpcError },
        { data: accountRow, error: accountError },
        { data: enrollmentRows, error: enrollmentError },
        { count: liveExamCount, error: liveExamError },
        { data: recentTests, error: recentTestsError },
        practicePages,
        { data: apps, error: appsError },
        { data: subs, error: subsError },
        attemptStatPages,
      ] = await Promise.all([
        canBiodata
          ? sb.rpc("admin_student_profile", { p_student_id: studentId })
          : Promise.resolve({ data: null, error: null }),
        canStatus && !canBiodata
          ? sb
              .from("profiles")
              .select("full_name, account_status")
              .eq("id", studentId)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        canClass
          ? sb
              .from("enrollments")
              .select("id, status, year_id, years(name)")
              .eq("student_id", studentId)
          : Promise.resolve({ data: [] as never[], error: null }),
        sb
          .from("test_attempts")
          .select("id", { count: "exact", head: true })
          .eq("student_id", studentId)
          .eq("state", "in_progress")
          .then((r) => ({ count: r.count, error: r.error })),
        visible.includes("test_history") || visible.includes("analytics")
          ? sb
              .from("test_attempts")
              .select(
                "id, test_id, state, score, max_score, percentage, rank, submitted_at, started_at, tests(title)"
              )
              .eq("student_id", studentId)
              .order("started_at", { ascending: false })
              .limit(25)
          : Promise.resolve({ data: [] as never[], error: null }),
        visible.includes("practice")
          ? fetchAllPages<{
              id: string;
              is_correct: boolean | null;
              subject_id: string | null;
            }>((from, to) =>
              sb
                .from("practice_answers")
                .select("id, is_correct, subject_id")
                .eq("student_id", studentId)
                .order("id")
                .range(from, to)
            )
          : Promise.resolve({ ok: true, data: [] as never[] }),
        canReadApps
          ? sb
              .from("subscription_applications")
              .select(
                "id, status, amount, currency, created_at, review_note, reviewed_at"
              )
              .eq("student_id", studentId)
              .order("created_at", { ascending: false })
              .limit(40)
          : Promise.resolve({ data: [] as never[], error: null }),
        canReadSubs
          ? sb
              .from("subscriptions")
              .select(
                "id, status, starts_at, ends_at, grace_days, created_at, subscription_plans(name)"
              )
              .eq("student_id", studentId)
              .order("created_at", { ascending: false })
              .limit(40)
          : Promise.resolve({ data: [] as never[], error: null }),
        // Analytics-only viewers cannot call admin_student_profile: compute the
        // same aggregates (submitted attempts) from RLS-readable rows instead.
        needsAttemptStats
          ? fetchAllPages<{
              percentage: number | null;
              submitted_at: string | null;
            }>((from, to) =>
              sb
                .from("test_attempts")
                .select("percentage, submitted_at")
                .eq("student_id", studentId)
                .eq("state", "submitted")
                .order("id")
                .range(from, to)
            )
          : Promise.resolve({ ok: true, data: [] as never[] }),
      ]);

      if (rpcError) return { ok: false, error: rpcError.message };
      const p = rpcData as AdminProfileRpc | null;
      if (canBiodata && !p?.profile) {
        return { ok: false, error: "not_found", notFound: true };
      }
      // A failed read is "unavailable", never "not found" or a zero/empty value.
      if (!canBiodata && canStatus && !accountError && !accountRow) {
        return { ok: false, error: "not_found", notFound: true };
      }
      const appsOrSubsFailed = Boolean(appsError || subsError);
      const unavailable = unavailableSections(visible, {
        account_status: Boolean(accountError),
        class: Boolean(enrollmentError),
        test_history: Boolean(recentTestsError),
        analytics: needsAttemptStats && !attemptStatPages.ok,
        practice: !practicePages.ok,
        subscription: appsOrSubsFailed,
        payment_history: appsOrSubsFailed,
      });
      const practiceRows = practicePages.data;
      const attemptStatRows = attemptStatPages.data;

      const liveClass = pickLiveEnrollment(
        (enrollmentRows ?? []) as {
          id: string;
          status: string;
          year_id: string;
          years?: { name?: string | null } | null;
        }[]
      );
      const yearName = liveClass
        ? yearNameFromEnrollment(liveClass)
        : (p?.enrollment?.year_name ?? null);
      const yearId = liveClass?.year_id ?? p?.enrollment?.year_id ?? null;
      const classStatus = liveClass?.status ?? p?.enrollment?.status ?? null;

      const pendingApp =
        (apps ?? []).find((a) => a.status === "pending") ?? null;
      const activeSub =
        (subs ?? []).find((s) =>
          subscriptionIsLiveAt(s.status, s.ends_at, s.grace_days ?? 0)
        ) ?? null;

      const hasLiveSub = Boolean(activeSub);
      const lock = deriveClassLockState({
        currentYearId: yearId,
        currentYearName: yearName,
        currentYearNumber: null,
        hasLiveSubscription: hasLiveSub,
        hasPendingApplication: Boolean(pendingApp),
        pendingApplicationId: pendingApp?.id ?? null,
        pendingApplicationYearId: yearId,
        pendingApplicationYearName: yearName,
        subscriptionYearId: yearId,
        subscriptionYearName: yearName,
      });

      const profileRow = canBiodata ? p?.profile : accountRow;
      const avatarKey = p?.profile?.avatar_object_key ?? null;
      const biodata = {
        full_name: profileRow?.full_name ?? null,
        email: p?.profile?.email ?? null,
        contact_number: null as string | null,
        college_name: p?.profile?.college_name ?? null,
        avatar_object_key: avatarKey,
        avatar_url: avatarKey ? avatarProxyUrl(studentId, avatarKey) : null,
        last_login_at: p?.profile?.last_login_at ?? null,
        account_status: canStatus ? (profileRow?.account_status ?? null) : null,
      };

      // Signup contact lives in Auth metadata. The service-role lookup runs
      // only for view_students holders (canReadBiodata), server-side, and
      // returns just the contact field.
      try {
        biodata.contact_number = await resolveAdminStudentContact({
          canReadBiodata: canBiodata,
          profileContact: null,
          loadAuthMetadata: async () => {
            const { data, error } = await createAdminClient().auth.admin.getUserById(studentId);
            if (error) throw error;
            return data.user?.user_metadata ?? null;
          },
          // Fresh checks (not the request-cached permission set): the admin
          // must still hold view_students and still read this student's class.
          recheckAccess: async () => {
            const [perm, scopeNow] = await Promise.all([
              sb.rpc("has_permission", { p_code: "view_students" }),
              sb.rpc("admin_can_read_student_class", { p_student_id: studentId }),
            ]);
            return (
              !perm.error && perm.data === true && student360ScopeAllowed(scopeNow)
            );
          },
        });
      } catch (err) {
        if (err instanceof StudentContactAccessLostError) {
          return { ok: false, error: "year_scope_denied" };
        }
        throw err;
      }

      const public_identity = toLeaderboardSafeIdentity({
        id: studentId,
        full_name: biodata.full_name ?? "Student",
        college_name: biodata.college_name,
        avatar_object_key: biodata.avatar_object_key,
      });

      let subscription: AdminStudentSubscriptionSnapshot | null = null;
      if (visible.includes("subscription")) {
        const plan = activeSub?.subscription_plans as unknown as
          | { name: string }
          | { name: string }[]
          | null
          | undefined;
        const planName = Array.isArray(plan)
          ? (plan[0]?.name ?? null)
          : (plan?.name ?? null);
        subscription = {
          has_live: hasLiveSub,
          status_label: activeSub
            ? "Active"
            : pendingApp
              ? "Pending application"
              : "No live subscription",
          plan_name: planName,
          starts_at: activeSub?.starts_at ?? null,
          ends_at: activeSub?.ends_at ?? null,
          year_id: yearId,
          year_name: yearName,
          pending_application_id: pendingApp?.id ?? null,
          pending_amount: pendingApp ? Number(pendingApp.amount) : null,
          pending_currency: pendingApp?.currency ?? null,
        };
      }

      const test_history: TestHistoryItem[] = visible.includes("test_history")
        ? (recentTests ?? []).map((row) => {
            const test = row.tests as unknown as { title: string } | null;
            return {
              attempt_id: row.id,
              test_id: row.test_id,
              test_title: test?.title ?? "Test",
              state: row.state,
              score: row.score,
              max_score: row.max_score,
              percentage: row.percentage,
              rank: row.rank,
              submitted_at: row.submitted_at,
              started_at: row.started_at,
            };
          })
        : [];

      const analytics: StudentAnalyticsStats | null = visible.includes(
        "analytics"
      )
        ? p
          ? {
              tests_taken: p.performance.tests_taken,
              average_percentage: p.performance.average_percentage,
              highest_percentage: p.performance.highest_percentage,
              last_test_at: p.performance.last_test_at,
            }
          : computeAttemptStats(
              (attemptStatRows ?? []) as {
                percentage: number | null;
                submitted_at: string | null;
              }[]
            )
        : null;

      let practice: PracticePerformanceSummary | null = null;
      if (visible.includes("practice")) {
        const rows = practiceRows ?? [];
        const correct = rows.filter((r) => r.is_correct).length;
        const subjects = new Set(
          rows
            .map((r) => r.subject_id as string | null)
            .filter((id): id is string => Boolean(id))
        );
        practice = {
          answers_count: rows.length,
          correct_count: correct,
          accuracy_percent:
            rows.length === 0
              ? null
              : Math.round((correct / rows.length) * 1000) / 10,
          subjects_practiced: subjects.size,
        };
      }

      const payment_history: PaymentHistoryItem[] = [];
      if (visible.includes("payment_history")) {
        for (const app of apps ?? []) {
          payment_history.push({
            id: app.id,
            kind: "application",
            status: app.status,
            amount: Number(app.amount),
            currency: app.currency,
            plan_name: null,
            created_at: app.created_at,
            starts_at: null,
            ends_at: null,
            review_note: app.review_note,
          });
        }
        for (const sub of subs ?? []) {
          const plan = sub.subscription_plans as unknown as
            | { name: string }
            | { name: string }[]
            | null;
          const planName = Array.isArray(plan)
            ? (plan[0]?.name ?? null)
            : (plan?.name ?? null);
          payment_history.push({
            id: sub.id,
            kind: "subscription",
            status: sub.status,
            amount: null,
            currency: null,
            plan_name: planName,
            created_at: sub.created_at,
            starts_at: sub.starts_at,
            ends_at: sub.ends_at,
            review_note: null,
          });
        }
        payment_history.sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
      }

      const detail: AdminStudentDetail = {
        student_id: studentId,
        biodata,
        public_identity,
        class: {
          year_id: yearId,
          year_name: yearName,
          enrollment_status: classStatus,
          lock,
          // Lock needs enrollments + live subscription + pending application.
          lock_known:
            canClass &&
            canReadSubs &&
            canReadApps &&
            !appsOrSubsFailed &&
            !enrollmentError,
        },
        subscription,
        test_history,
        analytics,
        practice,
        payment_history,
        practice_grants: (p?.subject_access ?? []).map((a) => ({
          subject_id: a.subject_id,
          subject_name: a.subject_name,
          granted: a.practice_granted,
        })),
        // Unknown (read failed) is treated as "in progress" so admin actions
        // that must not interrupt a live exam stay cautious.
        has_in_progress_exam: liveExamError ? true : (liveExamCount ?? 0) > 0,
        visible_sections: visible,
        unavailable_sections: unavailable,
      };

      return { ok: true, data: detail };
    },
  };
}
