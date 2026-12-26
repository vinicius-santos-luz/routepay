"use client";

import { useActionState, useEffect, useState } from "react";
import type { InvitationSummary } from "../application/member-repository";
import type { MembershipRole } from "../domain/organization";
import {
  createInvitationAction,
  revokeInvitationAction,
} from "./member-actions";
import { roleLabels } from "./organization-labels";

function OneTimeLink({
  token,
  onDismiss,
  warning,
}: {
  token: string;
  onDismiss: () => void;
  warning?: string | undefined;
}) {
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    queueMicrotask(() => setOrigin(window.location.origin));
  }, []);
  const link = origin ? `${origin}/invitations/accept#token=${token}` : "";
  return (
    <div
      role="status"
      className="mt-5 space-y-3 rounded-lg border border-line p-4"
    >
      <p className="text-sm">
        Copie agora e compartilhe apenas com o destinatário. O link não será
        exibido novamente e expira em 72 horas.
      </p>
      {warning && <p className="text-sm">{warning}</p>}
      {!origin && (
        <p className="text-sm">
          Ative o JavaScript para exibir o link privado.
        </p>
      )}
      <label htmlFor="invitation-link" className="block text-sm font-medium">
        Link privado do convite
      </label>
      <textarea
        id="invitation-link"
        readOnly
        value={link}
        rows={4}
        spellCheck={false}
        autoComplete="off"
        className="w-full min-w-0 rounded border border-muted p-3 font-mono text-sm break-all"
      />
      <button type="button" className="button-secondary" onClick={onDismiss}>
        Ocultar link
      </button>
    </div>
  );
}

function CreateInvitationForm({
  organizationId,
  role,
  onDismiss,
}: {
  organizationId: string;
  role: MembershipRole;
  onDismiss: () => void;
}) {
  const [state, action, pending] = useActionState(createInvitationAction, {
    error: null,
  });
  if (state.token)
    return (
      <OneTimeLink
        token={state.token}
        warning={state.warning}
        onDismiss={onDismiss}
      />
    );
  return (
    <section
      aria-labelledby="invite-title"
      className="rounded-2xl border border-line bg-white p-5 sm:p-6"
    >
      <h2 id="invite-title" className="text-xl font-semibold">
        Convidar membro
      </h2>
      <p className="mt-2 text-sm text-muted">
        Somente a conta Google verificada correspondente poderá aceitar. Nenhum
        e-mail será enviado automaticamente.
      </p>
      <form action={action} aria-busy={pending} className="mt-5 space-y-4">
        <input type="hidden" name="organizationId" value={organizationId} />
        <label className="block text-sm font-medium">
          E-mail do destinatário
          <input
            name="email"
            type="email"
            required
            maxLength={254}
            autoComplete="off"
            className="mt-2 block w-full min-w-0 rounded-lg border border-muted p-3"
          />
        </label>
        <label className="block text-sm font-medium">
          Papel
          <select
            name="role"
            defaultValue="OPERATOR"
            className="mt-2 block w-full rounded-lg border border-muted bg-white p-3"
          >
            {(role === "OWNER"
              ? (["OPERATOR", "ADMIN", "OWNER"] as const)
              : (["OPERATOR"] as const)
            ).map((value) => (
              <option key={value} value={value}>
                {roleLabels[value]}
              </option>
            ))}
          </select>
        </label>
        <p role="alert" className="text-sm">
          {state.error}
        </p>
        <button
          className="button-primary disabled:opacity-60"
          disabled={pending}
        >
          {pending ? "Criando…" : "Criar convite"}
        </button>
      </form>
    </section>
  );
}

function RevokeInvitationForm({
  invitation,
}: {
  invitation: InvitationSummary;
}) {
  const [state, action, pending] = useActionState(revokeInvitationAction, {
    error: null,
  });
  return (
    <form action={action} aria-busy={pending} className="mt-4 space-y-3">
      <input
        type="hidden"
        name="organizationId"
        value={invitation.organizationId}
      />
      <input type="hidden" name="invitationId" value={invitation.id} />
      <label className="flex items-start gap-2 text-sm">
        <input
          className="mt-1"
          name="confirm"
          type="checkbox"
          value="yes"
          required
        />
        Confirmo a revogação deste convite.
      </label>
      <button
        disabled={pending}
        className="button-secondary disabled:opacity-60"
      >
        {pending ? "Revogando…" : "Revogar convite"}
      </button>
      <p role="alert" className="text-sm">
        {state.error}
      </p>
      <p role="status" className="text-sm">
        {state.success}
      </p>
      {state.warning && (
        <p role="status" className="text-sm">
          {state.warning}
        </p>
      )}
    </form>
  );
}

export function InvitationAdmin({
  organizationId,
  role,
  invitations,
}: {
  organizationId: string;
  role: MembershipRole;
  invitations: InvitationSummary[];
}) {
  const [formGeneration, setFormGeneration] = useState(0);
  if (role !== "OWNER" && role !== "ADMIN") return null;
  return (
    <div className="mt-8 space-y-8">
      <CreateInvitationForm
        key={formGeneration}
        organizationId={organizationId}
        role={role}
        onDismiss={() => setFormGeneration((value) => value + 1)}
      />
      <section aria-labelledby="pending-title">
        <h2 id="pending-title" className="text-xl font-semibold">
          Convites pendentes
        </h2>
        <p className="mt-2 text-sm text-muted">
          Até 100 convites. Administradores veem e revogam somente os próprios
          convites de operador.
        </p>
        {invitations.length === 0 ? (
          <p className="mt-4 text-sm text-muted">
            Nenhum convite pendente disponível.
          </p>
        ) : (
          <ul className="mt-5 grid min-w-0 gap-4 lg:grid-cols-2">
            {invitations.map((invitation) => (
              <li
                key={invitation.id}
                className="min-w-0 rounded-2xl border border-line bg-white p-5"
              >
                <p className="font-medium break-all">
                  {invitation.recipientEmail}
                </p>
                <p className="mt-2 text-sm">{roleLabels[invitation.role]}</p>
                <p className="mt-2 text-sm text-muted">
                  Expira em{" "}
                  <time dateTime={invitation.expiresAt}>
                    {new Date(invitation.expiresAt).toLocaleString("pt-BR", {
                      timeZone: "America/Sao_Paulo",
                    })}
                  </time>
                </p>
                <RevokeInvitationForm invitation={invitation} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
