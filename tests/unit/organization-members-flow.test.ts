import { describe, expect, it, vi } from "vitest";
import { createInvitationFlow } from "@/modules/organizations/presentation/invitation-flow";
import { watchInvitationFragments } from "@/modules/organizations/presentation/invitation-fragment";
import type { MemberActionState } from "@/modules/organizations/presentation/member-actions";
import type { InvitationPreview } from "@/modules/organizations/application/member-repository";
import { OrganizationError } from "@/modules/organizations/domain/errors";
import { organizationId, otherOrganizationId } from "../fixtures/organizations";

const tokenA = "x".repeat(43),
  tokenB = "y".repeat(43);
const previewA: InvitationPreview = {
  organizationId,
  organizationName: "Alfa",
  role: "OPERATOR",
  expiresAt: "2026-11-11T12:00:00Z",
};
const previewB: InvitationPreview = {
  ...previewA,
  organizationId: otherOrganizationId,
  organizationName: "Beta",
};
/** Same-document event source, not a browser/HTTP integration test. */
class Navigation extends EventTarget {
  location = { hash: "", pathname: "/invitations/accept" };
  history = {
    replaceState: vi.fn((_state: unknown, _unused: string, _url: string) => {
      void _state;
      void _unused;
      void _url;
      this.location.hash = "";
    }),
  };
  navigate(fragment: string) {
    this.location.hash = fragment;
    this.dispatchEvent(new Event("hashchange"));
  }
}
function setup() {
  const actions = {
    preview: vi.fn(async (_token: string): Promise<MemberActionState> => {
      void _token;
      return { error: null, preview: previewA };
    }),
    accept: vi.fn(async (_token: string): Promise<MemberActionState> => {
      void _token;
      return { error: null, organizationId };
    }),
  };
  const flow = createInvitationFlow(actions);
  const source = new Navigation();
  flow.resume();
  const stop = watchInvitationFragments(source, flow.replaceToken);
  return { actions, flow, source, stop };
}

describe("ciclo de navegação e respostas de convites, sem DOM/rede", () => {
  it("captura o fragmento inicial, limpa URL e não faz consulta/aceitação automática", () => {
    const source = new Navigation();
    source.location.hash = `#token=${tokenA}`;
    const receive = vi.fn();
    const stop = watchInvitationFragments(source, receive);
    expect(receive.mock.calls[0]?.[0] === tokenA).toBe(true);
    expect(source.location.hash).toBe("");
    expect(source.history.replaceState).toHaveBeenCalledWith(
      null,
      "",
      "/invitations/accept",
    );
    stop();
    const current = setup();
    current.source.navigate(`#token=${tokenA}`);
    expect(current.actions.preview).not.toHaveBeenCalled();
    expect(current.actions.accept).not.toHaveBeenCalled();
    current.stop();
  });
  it("processa token em página já montada sem fragmento e reinicializa consulta/resultado ao trocar", async () => {
    const { flow, source, actions, stop } = setup();
    source.navigate(`#token=${tokenA}`);
    await flow.preview();
    await flow.accept(true);
    expect(flow.getSnapshot().organizationId).toBe(organizationId);
    const previousRevision = flow.getSnapshot().revision;
    source.navigate(`#token=${tokenB}`);
    expect(source.location.hash).toBe("");
    expect(flow.getSnapshot()).toMatchObject({
      hasToken: true,
      preview: null,
      organizationId: null,
      error: null,
      warning: null,
      pending: null,
    });
    expect(flow.getSnapshot().revision).toBeGreaterThan(previousRevision);
    actions.preview.mockResolvedValueOnce({ error: null, preview: previewB });
    await flow.preview();
    expect(flow.getSnapshot().preview?.organizationName).toBe("Beta");
    expect(actions.preview.mock.calls[1]?.[0] === tokenB).toBe(true);
    expect(JSON.stringify(flow.getSnapshot()).includes(tokenB)).toBe(false);
    stop();
  });
  it("ignora eventos nativos antigos enfileirados, sem apagar o convite mais novo", async () => {
    const { flow, source, actions, stop } = setup();
    const event = (value: string) =>
      Object.assign(new Event("hashchange"), {
        newURL: `http://localhost:3000/invitations/accept${value}`,
      });
    source.location.hash = `#token=${tokenB}`;
    source.dispatchEvent(event(`#token=${tokenA}`));
    expect(flow.getSnapshot().hasToken).toBe(false);
    source.dispatchEvent(event(`#token=${tokenB}`));
    expect(source.location.hash).toBe("");
    source.dispatchEvent(event(`#token=${tokenB}`));
    await flow.preview();
    expect(actions.preview.mock.calls[0]?.[0] === tokenB).toBe(true);
    source.dispatchEvent(event(""));
    expect(flow.getSnapshot().hasToken).toBe(false);
    stop();
  });
  it.each(["preview", "accept"] as const)(
    "ignora resposta tardia de %s de A após B já consultado",
    async (kind) => {
      const { flow, source, actions, stop } = setup();
      const deferred = Promise.withResolvers<MemberActionState>();
      source.navigate(`#token=${tokenA}`);
      let earlier: Promise<void>;
      if (kind === "preview") {
        actions.preview.mockReturnValueOnce(deferred.promise);
        earlier = flow.preview();
      } else {
        await flow.preview();
        actions.accept.mockReturnValueOnce(deferred.promise);
        earlier = flow.accept(true);
      }
      source.navigate(`#token=${tokenB}`);
      actions.preview.mockResolvedValueOnce({ error: null, preview: previewB });
      await flow.preview();
      deferred.resolve(
        kind === "preview"
          ? { error: null, preview: previewA }
          : { error: null, organizationId },
      );
      await earlier;
      expect(flow.getSnapshot()).toMatchObject({
        organizationId: null,
        preview: previewB,
        pending: null,
        error: null,
      });
      stop();
    },
  );
  it("ignora falha tardia de A sem expor seu token na tela de B", async () => {
    const { flow, source, actions, stop } = setup();
    const deferred = Promise.withResolvers<MemberActionState>();
    source.navigate(`#token=${tokenA}`);
    actions.preview.mockReturnValueOnce(deferred.promise);
    const earlier = flow.preview();
    source.navigate(`#token=${tokenB}`);
    await flow.preview();
    deferred.reject(new Error(`private:${tokenA}`));
    await earlier;
    expect(flow.getSnapshot().error).toBeNull();
    expect(JSON.stringify(flow.getSnapshot()).includes(tokenA)).toBe(false);
    stop();
  });
  it("retira listeners e ignora respostas após desmontagem; replay de efeitos não perde token", async () => {
    const { flow, source, actions, stop } = setup();
    const remove = vi.spyOn(source, "removeEventListener");
    source.navigate(`#token=${tokenA}`);
    stop();
    flow.pause();
    expect(remove).toHaveBeenCalledWith("hashchange", expect.any(Function));
    flow.resume();
    const stopAgain = watchInvitationFragments(source, flow.replaceToken);
    const deferred = Promise.withResolvers<MemberActionState>();
    actions.preview.mockReturnValueOnce(deferred.promise);
    const pending = flow.preview();
    expect(actions.preview.mock.calls[0]?.[0] === tokenA).toBe(true);
    stopAgain();
    flow.pause();
    const snapshot = flow.getSnapshot();
    source.navigate(`#token=${tokenB}`);
    deferred.resolve({ error: null, preview: previewB });
    await pending;
    expect(flow.getSnapshot()).toBe(snapshot);
    expect(snapshot.preview).toBeNull();
  });
  it("fragmento inválido/vazio invalida convite anterior; cada resposta usa sua geração", async () => {
    const { flow, source, actions, stop } = setup();
    source.navigate(`#token=${tokenA}`);
    await flow.preview();
    for (const fragment of ["#token=invalid", "#token=x&token=y", ""]) {
      source.navigate(fragment);
      expect(source.location.hash).toBe("");
      expect(flow.getSnapshot()).toMatchObject({
        hasToken: false,
        preview: null,
      });
    }
    await flow.accept(true);
    expect(actions.accept).not.toHaveBeenCalled();
    stop();
  });
  it("exige consulta e confirmação, impede submissão duplicada e não repete aceitação", async () => {
    const { flow, source, actions, stop } = setup();
    source.navigate(`#token=${tokenA}`);
    await flow.accept(true);
    expect(actions.accept).not.toHaveBeenCalled();
    await flow.preview();
    await flow.accept(false);
    expect(actions.accept).not.toHaveBeenCalled();
    const deferred = Promise.withResolvers<MemberActionState>();
    actions.accept.mockReturnValueOnce(deferred.promise);
    const pending = flow.accept(true);
    await flow.accept(true);
    expect(actions.accept).toHaveBeenCalledTimes(1);
    deferred.resolve({
      error: null,
      organizationId,
      warning: "Operação concluída; atualize a listagem.",
    });
    await pending;
    expect(flow.getSnapshot()).toMatchObject({
      hasToken: false,
      organizationId,
      warning: expect.any(String),
    });
    await flow.accept(true);
    expect(actions.accept).toHaveBeenCalledTimes(1);
    stop();
  });
  it("sanitiza falha de transporte atual e mantém referência estável para SSR/subscrições", async () => {
    const { flow, source, actions, stop } = setup();
    const listener = vi.fn();
    const unsubscribe = flow.subscribe(listener);
    expect(flow.getServerSnapshot()).toBe(flow.getServerSnapshot());
    source.navigate(`#token=${tokenA}`);
    actions.preview.mockRejectedValueOnce(new Error(`private:${tokenA}`));
    await flow.preview();
    expect(flow.getSnapshot().error).toBe(
      new OrganizationError("UNAVAILABLE").message,
    );
    expect(JSON.stringify(flow.getSnapshot()).includes(tokenA)).toBe(false);
    const notifications = listener.mock.calls.length;
    unsubscribe();
    flow.replaceToken(null);
    expect(listener).toHaveBeenCalledTimes(notifications);
    stop();
  });
});
