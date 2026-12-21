"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  acceptInvitationAction,
  previewInvitationAction,
} from "./member-actions";
import { watchInvitationFragments } from "./invitation-fragment";
import { createInvitationFlow } from "./invitation-flow";
import { roleLabels } from "./organization-labels";

const actions = {
  preview(token: string) {
    const form = new FormData();
    form.set("token", token);
    return previewInvitationAction({ error: null }, form);
  },
  accept(token: string) {
    const form = new FormData();
    form.set("token", token);
    form.set("confirm", "yes");
    return acceptInvitationAction({ error: null }, form);
  },
};

export function AcceptInvitation({
  authenticated,
  unavailable,
}: {
  authenticated: boolean;
  unavailable: boolean;
}) {
  const [flow] = useState(() => createInvitationFlow(actions));
  const state = useSyncExternalStore(
    flow.subscribe,
    flow.getSnapshot,
    flow.getServerSnapshot,
  );
  useEffect(() => {
    flow.resume();
    if (!authenticated || unavailable) flow.replaceToken(null);
    const stop = watchInvitationFragments(window, (token) =>
      flow.replaceToken(authenticated && !unavailable ? token : null),
    );
    return () => {
      stop();
      flow.pause();
    };
  }, [flow, authenticated, unavailable]);
  if (unavailable)
    return (
      <p role="alert">Convites indisponíveis. Tente novamente mais tarde.</p>
    );
  if (!authenticated)
    return (
      <div className="space-y-4">
        <p>
          Entre com a conta Google correspondente ao convite. Depois do login,
          abra novamente o link original recebido. O link não será encaminhado
          ao provedor de login.
        </p>
        <Link href="/login" className="button-primary">
          Entrar com Google
        </Link>
      </div>
    );
  if (state.organizationId)
    return (
      <div className="space-y-4">
        <p role="status">Convite aceito.</p>
        {state.warning && (
          <p role="status" className="text-sm">
            {state.warning}
          </p>
        )}
        <Link
          href={`/dashboard/organizations/${state.organizationId}`}
          className="button-primary"
        >
          Consultar organização
        </Link>
      </div>
    );
  if (!state.hasToken)
    return (
      <p role="status">
        Abra o link original do convite. Sem um link válido, nenhum acesso será
        concedido.
      </p>
    );
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        Você pode consultar o convite. O aceite está temporariamente
        indisponível.
      </p>
      {!state.preview ? (
        <form
          key={state.revision}
          method="post"
          aria-busy={state.pending === "preview"}
          onSubmit={(event) => {
            event.preventDefault();
            void flow.preview();
          }}
        >
          <button
            disabled={state.pending !== null}
            className="button-primary disabled:opacity-60"
          >
            {state.pending === "preview" ? "Consultando…" : "Consultar convite"}
          </button>
          <p role="alert" className="mt-4 text-sm">
            {state.error}
          </p>
        </form>
      ) : (
        <section className="space-y-4">
          <h2 className="text-xl font-semibold break-words">
            {state.preview.organizationName}
          </h2>
          <p>Papel: {roleLabels[state.preview.role]}</p>
          <p role="status">
            O aceite de convites está temporariamente indisponível. Nenhum
            acesso será concedido.
          </p>
        </section>
      )}
      <p className="text-xs text-muted">
        Não compartilhe este link. Ao atualizar ou sair desta página, será
        necessário abrir novamente o link original.
      </p>
    </div>
  );
}
