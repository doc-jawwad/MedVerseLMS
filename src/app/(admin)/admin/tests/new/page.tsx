import { requireAdmin } from "@/lib/auth/require-user";
import { requireAdminClass } from "@/lib/admin/require-admin-class";
import {
  adminNewTestNext,
  parseRequestedTestType,
} from "@/lib/tests/test-type";
import { TestConfigForm } from "../test-config-form";

export const metadata = { title: "Create test — MedVerse Admin" };

export default async function NewTestPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; type?: string | string[] }>;
}) {
  const { supabase } = await requireAdmin();
  const params = await searchParams;
  const testType = parseRequestedTestType(params.type);

  return requireAdminClass({
    searchYear: params.year,
    next: adminNewTestNext(params.type),
    children: async (year) => {
      const [{ data: years }, { data: subjects }] = await Promise.all([
        supabase.from("years").select("id, year_number").order("year_number"),
        supabase.from("subjects").select("id, name, year_id").order("name"),
      ]);

      return (
        <div className="grid gap-4">
          <h1 className="text-2xl font-semibold">
            {testType === "mock" ? "Create mock test" : "Create test"}
          </h1>
          <TestConfigForm
            years={years ?? []}
            subjects={subjects ?? []}
            initial={{ year_id: year.id, test_type: testType }}
            lockYear
          />
        </div>
      );
    },
  });
}
