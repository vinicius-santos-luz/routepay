import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { getSessionState } from "@/server/auth/session";
import { AcceptInvitation } from "@/modules/organizations/presentation/accept-invitation";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Aceitar convite",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function InvitationPage() {
  const state = await getSessionState();
  return (
    <div className="mx-auto max-w-7xl px-6 py-8 lg:px-10">
      <Brand />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-lg py-16 sm:py-24"
      >
        <h1 className="mb-6 text-3xl font-semibold tracking-tight">
          Convite de organização
        </h1>
        <div className="rounded-2xl border border-line bg-white p-5 sm:p-6">
          <AcceptInvitation
            authenticated={state.status === "authenticated"}
            unavailable={state.status === "unavailable"}
          />
        </div>
        <Link
          href="/dashboard/organizations"
          className="mt-6 inline-block text-sm text-emerald underline underline-offset-4"
        >
          Ir para organizações
        </Link>
      </main>
    </div>
  );
}
