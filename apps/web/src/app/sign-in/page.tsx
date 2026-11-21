import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { GoogleSignIn } from "@/app/sign-in/google-sign-in";
import { Brand } from "@/components/brand";
import { Skeleton } from "@/components/ui/skeleton";
import { safeNext } from "@/lib/safe-next";
import { auth, googleSignInConfigured } from "@/server/auth";

export const metadata: Metadata = { title: "Sign in" };

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <main className="grid min-h-svh place-items-center bg-background p-4">
      <div className="flex w-full max-w-sm flex-col gap-6 rounded-xl border bg-card p-6 shadow-sm">
        <Link href="/" className="w-fit rounded-md">
          <Brand />
        </Link>
        <div className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold">Sign in</h1>
          <p className="text-muted-foreground">
            Build, test and run your voice agents. New here? Signing in creates
            your workspace.
          </p>
        </div>
        <Suspense fallback={<Skeleton className="h-9 w-full" />}>
          <SignInOptions searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function SignInOptions({
  searchParams,
}: Pick<PageProps<"/sign-in">, "searchParams">) {
  const { next, error } = await searchParams;
  const destination = safeNext(next);
  if (await auth.api.getSession({ headers: await headers() }))
    redirect(destination);

  if (!googleSignInConfigured) {
    return (
      <p role="alert" className="text-destructive">
        Google sign-in isn&apos;t set up. Add GOOGLE_CLIENT_ID and
        GOOGLE_CLIENT_SECRET to the repo&apos;s .env file, then restart the
        dashboard.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="text-destructive">
          Google sign-in didn&apos;t finish. Please try again.
        </p>
      )}
      <GoogleSignIn next={destination} />
    </div>
  );
}
