# Bloqueio de aceite: estado e evidências

Registro da **correção offline de 21/12/2026**, fuso America/Sao_Paulo. Naquela etapa,
nenhum banco foi consultado e nenhuma migration foi executada.

**Atualização posterior:** a validação final aplicou 0001–0004 em cluster descartável
e aprovou 52/66 cenários legados e 35 verificações adicionais. Não utilizou
`routepay_dev` nem alterou bancos permanentes. O [relatório final](final-validation-20261221.md)
é a referência atual para execução PostgreSQL, limitações e preparação do staging.

## Estado ao concluir a correção offline

| Escopo                         | Evidência e limite                                                                                                                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Aplicação deste checkout       | A ação recusa sem consultar sessão/pool. O caso de uso autentica e valida a entrada, mas nunca chama o repositório de aceite. Não existe flag de ambiente ou prova do navegador que libere a operação.          |
| Fundação offline de e-mail     | Código, contratos e testes simulados preservados. Sem transporte de e-mail, adapter SQL, endpoint ou habilitação produtiva.                                                                                     |
| Migration 0004                 | Arquivo preparado, não aplicado. Substitui a função legada por recusa incondicional e SECURITY INVOKER, preserva OID/assinatura, revoga grants com CASCADE e verifica permissões efetivas e caminhos indiretos. |
| PostgreSQL isolado, porta 5433 | Relatórios locais históricos de 0001/0002 e 0003 consultados hoje. Não comprovam estado atual ou segurança de 0004.                                                                                             |
| Desenvolvimento, porta 5432    | A documentação de 08/11/2026 registra 0001/0002. Os estudos de 09/11 e 15/11 registram, por informação do responsável, 0003 apenas no cluster isolado. Não houve verificação do estado atual.                   |

Sem a aplicação autorizada de `0004`, um banco com `0003` ainda contém a função
SQL legada. O bloqueio da aplicação deste checkout não altera esse banco nem
protege versões antigas da aplicação. Nenhum vínculo existente foi removido ou
teve papel alterado; o bloqueio impede novos aceites.

## Evidências históricas locais

Arquivos ignorados pelo Git, consultados em 21/12/2026. Não contêm timestamp de
execução; não atribuímos a eles uma data de execução nem usamos mtime como prova.
Os hashes identificam exatamente os arquivos consultados, não atestam sua origem.

| Arquivo sob test-results                                            | Resultado registrado                                       | SHA-256                                                          |
| ------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------- |
| org-integration/report-6fcc2d07-eede-400b-8073-d39fb5d77737.json    | APROVADA; 52 resultados APROVADO                           | e987814c9e874c0a963ab0ceec6fb9568f0dd4558864b0068d278e80c412244e |
| member-integration/report-ecc9f9cd-5217-4610-9f95-3d86fd837347.json | APROVADA; phase=suite; 66 aprovados, 0 falhos, 0 pendentes | a97664b022610a935c1e116ca840a5a002646a6e80f818dff8deb1e982816dbd |

Os registros de arquitetura de 09/11/2026 e 15/11/2026 atribuíam o resultado de 66
cenários a contexto informado pelo responsável. O relatório local é evidência
histórica separada; não representa reexecução por esta correção. Também existe
um preflight antigo BLOQUEADA e outro APROVADA; nenhum dos dois substitui a suíte
completa nem valida a 0004. Os resultados antigos não comprovam fluxos HTTP novos.

## Validação desta correção

Resultados observados em **21/12/2026**, com Node.js 24.21.0 e npm 11.19.0. A
formatação foi aplicada aos arquivos alterados. Os demais comandos rodaram em cópia
temporária dos fontes e das dependências instaladas, sem dotenv/test-results e com
ambiente de processo limpo. Não foram executados scripts de integração PostgreSQL
com conexão; o self-check invocado por testes unitários apenas carrega módulos.

| Comando                                                  | Resultado                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------- |
| prettier --write --ignore-unknown nos arquivos alterados | Concluído; SQL continua revisado estaticamente, sem parser Prettier |
| npm run format:check                                     | Aprovado                                                            |
| npm run lint                                             | Aprovado, zero warnings                                             |
| npm run typecheck                                        | Aprovado                                                            |
| npm test                                                 | 766 testes aprovados em 35 arquivos                                 |
| npm run build                                            | Aprovado, Next.js 16.4.5/Turbopack                                  |
| npm audit --audit-level=moderate                         | Zero vulnerabilidades, incluindo dependências de desenvolvimento    |
| npm audit --omit=dev --audit-level=moderate              | Zero vulnerabilidades de produção                                   |
| git diff --check                                         | Sem erros                                                           |

A suíte unitária inclui recusa de token/sessão válidos, chamada direta à ação, tentativas
de flags e prova do navegador, ausência de chamada ao pool/repositório e preservação
de vínculos/papéis. A migration tem verificação estrutural estática; isso não
comprova sintaxe executável, ACLs reais ou concorrência no PostgreSQL.

## Arquivos desta correção

Delta da correção offline sobre o conteúdo que já estava preparado no index:
**23 arquivos**. Naquela etapa, o index foi preservado. As migrations 0001–0003,
o workflow CI e as dependências permaneceram inalterados. A validação final
posterior atualizou a documentação e o staging conforme solicitação específica.

- Banco: `db/migrations/0004_block_invitation_acceptance.sql`.
- Aplicação: `src/modules/organizations/application/member-use-cases.ts`,
  `src/modules/organizations/domain/errors.ts`,
  `src/modules/organizations/presentation/member-actions.ts` e
  `src/modules/organizations/presentation/accept-invitation.tsx`.
- Fundação offline: `src/modules/organizations/application/email-proof-use-cases.ts`
  (somente referência da futura migration de 0004 para 0005).
- Testes: `tests/unit/invitation-acceptance-lockdown.test.ts`,
  `tests/unit/organization-members-use-cases.test.ts`,
  `tests/unit/organization-members-actions.test.ts`,
  `tests/unit/organization-members-composition.test.ts`,
  `tests/unit/database-cli.test.ts`, `tests/unit/database-migrations.test.ts` e
  `tests/integration/members.ts`.
- Documentação: `README.md`, `docs/architecture/authentication.md`,
  `docs/architecture/foundation.md`, `docs/architecture/organizations.md`,
  `docs/architecture/organization-members.md`,
  `docs/architecture/invitation-identity-freshness.md`,
  `docs/architecture/invitation-step-up-offline.md`,
  `docs/architecture/invitation-email-proof.md`,
  `docs/testing/organization-members-integration.md` e este registro.

## Integração futura, somente com autorização separada

1. Revisar/aplicar 0004 em instância isolada autorizada, conferindo histórico e
   checksums de 0001–0004. Não modificar 0003 nem escrever histórico manualmente.
2. Com usuário, sessão e convite sintéticos válidos, registrar snapshots dos
   vínculos (incluindo papéis/versões) e do convite. A chamada SQL como app deve
   falhar com 42501. Repetir pelo owner e por wrapper deve chegar à recusa fixa.
3. Conferir grants efetivos, PUBLIC, roles herdadas/SET ROLE, grants por coluna,
   overloads e entradas SECURITY DEFINER acessíveis. Alterações de privilégios em
   testes adversariais devem ocorrer somente em transações revertidas e não podem
   deixar grants extras. A migration deve abortar ao detectar acesso indireto.
4. Comparar snapshots após recusa, aceites simultâneos e tentativas concorrentes
   com revogação. Nenhum vínculo ou papel deve mudar por tentativa de aceite;
   revogação autorizada conserva seu comportamento próprio.
5. Preservar os testes de integridade e concorrência de 0003 como baseline separado.
   O runner antigo rejeita histórico com 0004 antes das fixtures. Não remover a
   migration ou restaurar EXECUTE para executar cenários legados em banco atualizado.

`0004` reserva-se ao bloqueio. A futura persistência/entrega de prova de e-mail
fica planejada para `0005`, sem SQL ou envio real implementado. Reabilitar aceite
exigirá revisão própria, prova atual vinculada à sessão/usuário/convite/endereço e
consumo atômico, além de testes reais de falha, replay, rollback e concorrência.
