"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  isYearId,
  writeAdminSelectedYearId,
} from "@/lib/admin/selected-class";
import { adminCanAccessYear } from "@/lib/admin/year-assignments";
import { adminClassRedirectTarget } from "@/lib/admin/class-redirect";

/**
 * Sets the durable admin class cookie and redirects with `?year=` so
 * shareable URLs and the cookie stay aligned (proxy also syncs URL → cookie).
 * Limited admins must pass admin_can_access_year (Main Admin always can).
 */
export async function setAdminClassAction(formData: FormData) {
  const yearId = String(formData.get("yearId") ?? "");
  const nextRaw = String(formData.get("next") ?? "/admin/library");
  if (!isYearId(yearId)) {
    redirect("/admin/library");
  }
  const allowed = await adminCanAccessYear(yearId);
  if (!allowed) {
    redirect("/admin/library");
  }
  await writeAdminSelectedYearId(yearId);
  revalidatePath("/admin");
  redirect(adminClassRedirectTarget(nextRaw, yearId));
}
