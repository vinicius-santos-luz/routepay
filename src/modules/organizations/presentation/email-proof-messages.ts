/** Future presentation contract only. No endpoint, action or code-bearing DTO. */
export function emailProofRequestMessage() {
  return "Se a solicitação estiver autorizada, as instruções serão encaminhadas ao endereço do convite. Aguarde antes de solicitar novamente.";
}

export function emailProofAcceptanceMessage(
  result: "ACCEPTED" | "NOT_COMPLETED" | "RESULT_UNKNOWN",
) {
  if (result === "ACCEPTED") return "Convite aceito.";
  if (result === "RESULT_UNKNOWN")
    return "Não foi possível confirmar o resultado. Consulte seus vínculos antes de repetir a operação.";
  return "Não foi possível concluir. Confira a sessão, o convite e as instruções recebidas.";
}
