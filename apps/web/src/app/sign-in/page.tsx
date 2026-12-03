import { ArrowLeftIcon, CheckIcon, CircleAlertIcon } from "lucide-react";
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

// Facts about how the product works, shown beside the sign-in card on wide screens.
const SIGN_IN_POINTS = [
  "Describe your business; the builder designs the call flow",
  "Test your agent in the browser before anyone calls it",
  "Nothing takes calls until you approve it",
];

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <main className="grid min-h-svh bg-background lg:grid-cols-2">
      <section
        aria-label="About the product"
        className="relative hidden flex-col justify-between overflow-hidden border-r bg-glow p-10 lg:flex"
      >
        <Link href="/" className="w-fit rounded-md">
          <Brand />
        </Link>
        <div className="flex max-w-md flex-col gap-6">
          <p className="font-heading text-4xl leading-[1.15] tracking-[-0.02em] text-balance">
            AI voice agents for Telugu, Hindi and English calls.
          </p>
          <ul className="flex flex-col gap-3 text-muted-foreground">
            {SIGN_IN_POINTS.map((point) => (
              <li key={point} className="flex items-start gap-2.5">
                <CheckIcon
                  className="mt-0.5 size-4 shrink-0 text-highlight-foreground"
                  aria-hidden
                />
                {point}
              </li>
            ))}
          </ul>
        </div>
        <Link
          href="/"
          className="flex w-fit items-center gap-1.5 rounded-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="size-4" aria-hidden />
          Back to home
        </Link>
      </section>
      <div className="grid place-items-center bg-glow p-4 lg:bg-none">
        <div className="flex w-full max-w-sm flex-col gap-6 rounded-xl border-gradient p-6 shadow-elevated sm:p-8">
          <Link href="/" className="w-fit rounded-md lg:hidden">
            <Brand />
          </Link>
          <div className="flex flex-col gap-1.5">
            <h1 className="text-3xl">Sign in</h1>
            <p className="text-muted-foreground">
              Build, test and run your voice agents. New here? Signing in
              creates your workspace.
            </p>
          </div>
          <Suspense fallback={<Skeleton className="h-10 w-full rounded-lg" />}>
            <SignInOptions searchParams={searchParams} />
          </Suspense>
        </div>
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
      <p
        role="alert"
        className="flex gap-2 rounded-lg bg-destructive-soft p-3 text-destructive"
      >
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        Google sign-in isn&apos;t set up. Add GOOGLE_CLIENT_ID and
        GOOGLE_CLIENT_SECRET to the repo&apos;s .env file, then restart the
        dashboard.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p
          role="alert"
          className="flex gap-2 rounded-lg bg-destructive-soft p-3 text-destructive"
        >
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          Google sign-in didn&apos;t finish. Please try again.
        </p>
      )}
      <GoogleSignIn next={destination} />
    </div>
  );
}
