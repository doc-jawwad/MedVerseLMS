/**
 * Resolve a student contact number for the permission-gated Admin Student 360.
 * Signup stores contact_number in Auth user metadata, not profiles.
 * Never use this editable metadata for authorization.
 */
function asContact(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const contact = value.trim();
  return contact.length > 0 ? contact : null;
}

/** Thrown when permission/class access was lost during the privileged lookup. */
export class StudentContactAccessLostError extends Error {
  constructor() {
    super("student_360_access_lost");
    this.name = "StudentContactAccessLostError";
  }
}

export async function resolveAdminStudentContact(args: {
  canReadBiodata: boolean;
  profileContact: unknown;
  loadAuthMetadata: () => Promise<unknown>;
  /**
   * Fresh (uncached) permission + class check, run AFTER the privileged lookup
   * and before any value is returned. Anything other than `true` (including a
   * rejection) fails closed with StudentContactAccessLostError.
   */
  recheckAccess?: () => Promise<boolean>;
}): Promise<string | null> {
  // No privileged Auth lookup for analytics/payment-only viewers.
  if (!args.canReadBiodata) return null;
  const stored = asContact(args.profileContact);
  if (stored) return stored;

  let contact: string | null = null;
  try {
    const metadata = await args.loadAuthMetadata();
    if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
      contact = asContact((metadata as Record<string, unknown>).contact_number);
    }
  } catch {
    // A transient Auth failure must not take down the rest of Student 360.
    contact = null;
  }

  if (args.recheckAccess) {
    let still = false;
    try {
      still = (await args.recheckAccess()) === true;
    } catch {
      still = false;
    }
    if (!still) throw new StudentContactAccessLostError();
  }
  return contact;
}
