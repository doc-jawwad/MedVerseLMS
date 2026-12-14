import Link from "next/link";
import { requireAdmin } from "@/lib/auth/require-user";
import { requireAdminClass } from "@/lib/admin/require-admin-class";
import { requireAdminAnyPermission } from "@/lib/admin/require-admin-permission";
import { yearDisplayName } from "@/lib/library/types";
import { adminCreateTestHref } from "@/lib/tests/test-type";
import { formatDateTime } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  DraftTestDeleteButton,
  DraftTestEditLink,
} from "./draft-test-actions";

export const metadata = { title: "Tests — MedVerse Admin" };

const statusVariant: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  published: "default",
  draft: "secondary",
  closed: "outline",
  archived: "outline",
  invalidated: "destructive",
};

export default async function AdminTestsPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; type?: string }>;
}) {
  const gate = await requireAdminAnyPermission(
    ["publish_tests", "edit_questions"],
    "Tests"
  );
  if (gate.denied) return gate.denied;
  const canDeleteDraft = gate.perms.has("publish_tests");
  const { supabase } = await requireAdmin();
  const params = await searchParams;
  const typeFilter = params.type === "mock" ? "mock" : params.type === "formal" ? "formal" : null;

  return requireAdminClass({
    searchYear: params.year,
    next: "/admin/tests",
    children: async (year) => {
      let query = supabase
        .from("tests")
        .select(
          "id, title, status, test_type, opens_at, closes_at, duration_minutes, years(year_number), subjects(name), test_questions(count)"
        )
        .eq("year_id", year.id)
        .order("created_at", { ascending: false });
      if (typeFilter) query = query.eq("test_type", typeFilter);
      const { data: tests } = await query;

  return (
    <div className="grid gap-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {typeFilter === "mock" ? "Mock Tests" : typeFilter === "formal" ? "Formal Tests" : "Tests"}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {yearDisplayName(year)} — publish, schedule, and review assessments.
            {typeFilter && (
              <Link href="/admin/tests" className="ml-2 text-primary hover:underline text-xs">
                Show all
              </Link>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canDeleteDraft && (
            <Button asChild variant="outline" className="h-9">
              <Link href={`/admin/tests/open-list?year=${year.id}`}>
                Open-test groups
              </Link>
            </Button>
          )}
          <Button asChild className="h-9">
            <Link href={adminCreateTestHref(typeFilter)} data-testid="admin-create-test-link">
              {typeFilter === "mock" ? "Create mock test" : "Create test"}
            </Link>
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border/80 bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-[10rem]">Title</TableHead>
              <TableHead>Type</TableHead>
              <TableHead className="hidden sm:table-cell">Year</TableHead>
              <TableHead className="hidden md:table-cell">Subject</TableHead>
              <TableHead>Questions</TableHead>
              <TableHead className="hidden lg:table-cell">Window</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(tests ?? []).length === 0 && (
              <TableRow>
                <TableCell colSpan={8} className="text-center text-muted-foreground">
                  No tests yet.
                </TableCell>
              </TableRow>
            )}
            {(tests ?? []).map((t) => {
              const y = t.years as unknown as { year_number: number } | null;
              const s = t.subjects as unknown as { name: string } | null;
              const qc = (t.test_questions as unknown as { count: number }[])?.[0]?.count ?? 0;
              const isDraft = t.status === "draft";
              return (
                <TableRow key={t.id} data-testid={`test-row-${t.id}`}>
                  <TableCell>
                    <Link href={`/admin/tests/${t.id}`} className="font-medium hover:underline">
                      {t.title}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={t.test_type === "mock" ? "secondary" : "outline"}
                      data-testid={`test-type-badge-${t.id}`}
                    >
                      {t.test_type === "mock" ? "Mock" : "Formal"}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    Y{y?.year_number}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    {s?.name ?? "—"}
                  </TableCell>
                  <TableCell>{qc}</TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground lg:table-cell">
                    {t.opens_at ? formatDateTime(t.opens_at) : "unscheduled"}
                    {" → "}
                    {t.closes_at ? formatDateTime(t.closes_at) : "?"}
                  </TableCell>
                  <TableCell>
                    <Badge variant={statusVariant[t.status] ?? "outline"}>{t.status}</Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {isDraft ? (
                        <>
                          <DraftTestEditLink testId={t.id} />
                          {canDeleteDraft && (
                            <DraftTestDeleteButton testId={t.id} title={t.title} />
                          )}
                        </>
                      ) : (
                        <>
                          <Link
                            href={`/admin/tests/${t.id}`}
                            className="text-sm text-primary hover:underline"
                            aria-label={`Manage ${t.title}`}
                          >
                            Manage
                          </Link>
                          <Link
                            href={`/admin/tests/${t.id}/results`}
                            className="text-sm text-muted-foreground hover:underline"
                          >
                            Results
                          </Link>
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
    },
  });
}
