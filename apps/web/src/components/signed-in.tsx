import { requireOrg } from "@/server/tenancy";

/** Sample pages show their content only to a signed-in workspace, like every other page (requireOrg redirects). */
export async function SignedIn({ children }: { children: React.ReactNode }) {
  await requireOrg();
  return children;
}
