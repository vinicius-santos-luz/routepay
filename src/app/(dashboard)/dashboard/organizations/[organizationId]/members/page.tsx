import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/server/auth/session";
import { getOrganizationUseCases } from "@/server/authorization/organizations";
import { getMemberUseCases } from "@/server/authorization/organization-members";
import { OrganizationError } from "@/modules/organizations/domain/errors";
import { OrganizationUnavailable } from "@/modules/organizations/presentation/organization-unavailable";
import { InvitationAdmin } from "@/modules/organizations/presentation/invitation-admin";
import { roleLabels } from "@/modules/organizations/presentation/organization-labels";

export const metadata = {
  title: "Membros e convites",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

async function loadMembers(organizationId: string) {
  const organization = await getOrganizationUseCases().find(organizationId);
  if (organization.status !== "ACTIVE")
    throw new OrganizationError("ACCESS_DENIED");
  const useCases = getMemberUseCases();
  const members = await useCases.listMembers(organizationId);
  const admin = organization.role === "OWNER" || organization.role === "ADMIN";
  const invitations = admin
    ? await useCases.listInvitations(organizationId)
    : [];
  return { organization, members, admin, invitations };
}

export default async function MembersPage({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}) {
  await requireSession();
  const { organizationId } = await params;
  let data: Awaited<ReturnType<typeof loadMembers>>;
  try {
    data = await loadMembers(organizationId);
  } catch (error) {
    if (
      error instanceof OrganizationError &&
      (error.code === "ACCESS_DENIED" || error.code === "INVALID_INPUT")
    )
      notFound();
    return <OrganizationUnavailable />;
  }
  const { organization, members, admin, invitations } = data;
  return (
    <>
      <Link
        href={`/dashboard/organizations/${organization.id}`}
        className="text-sm text-emerald underline underline-offset-4"
      >
        Voltar à organização
      </Link>
      <p className="eyebrow mt-7 mb-3 text-emerald">{organization.name}</p>
      <h1 className="text-3xl font-semibold tracking-tight">
        Membros e convites
      </h1>
      <section aria-labelledby="members-title" className="mt-8">
        <h2 id="members-title" className="text-xl font-semibold">
          Membros
        </h2>
        <p className="mt-2 text-sm text-muted">
          Até 100 vínculos. Alterar papéis, remover e readmitir membros ainda
          não está disponível.
        </p>
        {members.length === 0 ? (
          <p className="mt-4 text-sm text-muted">Nenhum membro disponível.</p>
        ) : (
          <ul className="mt-5 grid min-w-0 gap-4 sm:grid-cols-2">
            {members.map((member) => (
              <li
                key={member.id}
                className="min-w-0 rounded-2xl border border-line bg-white p-5"
              >
                <p className="font-medium break-words">
                  {member.name || "Sem nome"}
                </p>
                <p className="mt-2 text-sm">{roleLabels[member.role]}</p>
                <p className="mt-2 text-sm text-muted">
                  {
                    {
                      ACTIVE: "Ativo",
                      SUSPENDED: "Suspenso",
                      REMOVED: "Removido",
                    }[member.status]
                  }
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
      {admin && (
        <InvitationAdmin
          organizationId={organization.id}
          role={organization.role}
          invitations={invitations}
        />
      )}
    </>
  );
}
