export type OrganizationErrorCode =
  | "INVALID_INPUT"
  | "UNAUTHENTICATED"
  | "ACCESS_DENIED"
  | "INVALID_TRANSITION"
  | "DUPLICATE_MEMBERSHIP"
  | "OWNER_REQUIRED"
  | "INVITATION_UNAVAILABLE"
  | "INVITATION_CONFLICT"
  | "INVITATION_ACCEPTANCE_BLOCKED"
  | "UNAVAILABLE";

const messages: Record<OrganizationErrorCode, string> = {
  INVALID_INPUT: "Confira os dados e os identificadores informados.",
  UNAUTHENTICATED: "Entre novamente para acessar suas organizações.",
  ACCESS_DENIED: "Organização não encontrada ou acesso não autorizado.",
  INVALID_TRANSITION: "Esta mudança de estado não é permitida.",
  DUPLICATE_MEMBERSHIP: "Já existe um vínculo deste usuário com a organização.",
  OWNER_REQUIRED: "Uma organização ativa precisa de um proprietário ativo.",
  INVITATION_UNAVAILABLE:
    "Convite indisponível para esta conta. Confira o link e a conta Google utilizada.",
  INVITATION_CONFLICT:
    "Não foi possível criar o convite. Confira os convites pendentes.",
  INVITATION_ACCEPTANCE_BLOCKED:
    "O aceite de convites está temporariamente indisponível. Nenhum acesso foi concedido.",
  UNAVAILABLE:
    "Organizações indisponíveis no momento. Tente novamente mais tarde.",
};

export class OrganizationError extends Error {
  constructor(readonly code: OrganizationErrorCode) {
    super(messages[code]);
    this.name = "OrganizationError";
  }
}
