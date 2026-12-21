# Validação técnica final — 21/12/2026

Branch: `feat/routepay-members-invitations-20261221`. Registro posterior à correção
offline de aceite. O banco de desenvolvimento não foi acessado ou alterado.

## Resultado PostgreSQL

**APROVADO no ambiente descartável.** PostgreSQL **18.7**, Node.js 24.21.0.
Rodada final: **17:23:35–17:23:45 de 21/12/2026**, America/Sao_Paulo
(`2026-12-21T20:23:35.401Z` a `2026-12-21T20:23:45.082Z` em UTC).

| Suíte                                        | Casos aprovados | Falhos/pendentes |
| -------------------------------------------- | --------------- | ---------------- |
| Fundação 0001/0002                           | 52              | 0                |
| Membros/convites 0003, antes do bloqueio SQL | 66              | 0                |
| Verificações adicionais, após 0004           | 35              | 0                |
| Total integrado                              | **153**         | **0**            |

Os cenários legados de aceitação/concorrência foram executados **antes** de 0004,
com identidades fictícias. Depois de 0004, o destinatário de teste continuou sem
vínculo na organização convidante. Nenhuma tentativa de aceite consumiu o convite
ou alterou papéis. Os controles legítimos criaram outra organização com seu primeiro
OWNER e revogaram um convite; essas mutações deliberadas não são aceites indevidos.

## Isolamento comprovado

- `initdb` criou diretório novo, privado (0700), sem links simbólicos.
- Socket Unix exclusivo em diretório 0700; `listen_addresses=''`, sem TCP.
  A configuração HBA rejeitou conexões host.
- Nenhuma variável de ambiente, dotenv, URL, senha ou serviço PostgreSQL existente
  foi carregado. As roles foram criadas no cluster novo, sem senhas reutilizadas.
  O trust local ficou restrito ao socket privado do usuário executor.
- Banco novo: `routepay_validation_4599794d57bb`. Não foi criado nem utilizado
  `routepay_dev`; sua ausência no catálogo desse cluster foi conferida.
- Identidade conferida por banco, current_user/session_user, cluster aleatório,
  proprietário, configuração do servidor, PID e diretório de dados próprios.
  System identifier descartável: `7721855625459679455`.
- Roles app/migrator sem SUPERUSER, CREATEDB, CREATEROLE, REPLICATION ou BYPASSRLS.
  O bootstrap administrativo existiu exclusivamente no cluster descartável.
- Cluster encerrado por `pg_ctl` no diretório recém-criado e removido ao fim.
  Nenhuma instância existente foi iniciada, parada ou conectada.

## Migrations e adaptação restrita do alvo

As migrations antigas fixam `routepay_dev` em cinco referências de ACL. Para
respeitar a proibição de utilizar esse banco, o executor substituiu **somente**
esse identificador pelo banco aleatório na cópia SQL enviada ao cluster descartável:
três ocorrências em 0001, uma em 0002 e uma em 0003. Os arquivos do repositório
não foram editados. A 0004 foi executada **sem substituições e byte a byte**.

| Migration                            | SHA-256 do arquivo original                                        | Referências de banco adaptadas |
| ------------------------------------ | ------------------------------------------------------------------ | ------------------------------ |
| 0001_better_auth.sql                 | `9fc3fc47f41c6bd5f864539fee7426ba7380a00cc17abef2b3e7920979424ec1` | 3                              |
| 0002_organizations.sql               | `d2d720527711c52ec5ed23fbaba6876e6bf6cd822b8ee244c507f89f9bf253b0` | 1                              |
| 0003_organization_members.sql        | `4d70a5964df1515c14296846bf37b50fd5fd09472376c73c09c5094a8569cfe1` | 1                              |
| 0004_block_invitation_acceptance.sql | `83f22c6165359b96de1479c0c6c5ceb39df75b0342e12a37194447fb7431d337` | 0                              |

A **0003 permanece idêntica** à implementação anteriormente testada e ao conteúdo
original do index. O hash `4d70a5964df1515c14296846bf37b50fd5fd09472376c73c09c5094a8569cfe1`
é o mesmo dos testes anteriores. O histórico isolado registrou os checksums dos
fontes originais; os hashes abaixo identificam o SQL com o binding do banco aplicado.

| Migration | SHA-256 efetivamente enviado ao PostgreSQL                         |
| --------- | ------------------------------------------------------------------ |
| 0001      | `cc6749ec49d674c05a9a236f3e5a11f8cfa38b3f5ff5932b7311c18bbde2a3d3` |
| 0002      | `53f3045f1a19afe166e8196236438a8d345deb33416a622307c1d03106d19bb6` |
| 0003      | `fcf5b68cd331b80ef71f178d842a5608ff31ed17e3d7a921342cccd255a1a957` |
| 0004      | `83f22c6165359b96de1479c0c6c5ceb39df75b0342e12a37194447fb7431d337` |

Cada migration e seu registro no histórico foram instalados na mesma transação.
Na cópia temporária dos testes legados, foram adaptados apenas:
`postgres-target.ts` (socket, porta, banco, cluster e verificações de identidade
para transporte Unix) e um literal de banco no teste de ACL em `organizations.ts`.
Nenhuma política de destino, runner ou teste original do repositório foi afrouxado.
Os runners publicados continuam exigindo seus alvos originais e recusando histórico
incompatível; não apontar esses runners ao desenvolvimento para repetir esta rodada.

## Evidência dos 35 controles

| Nº  | Verificação                                                                    | Resultado |
| --- | ------------------------------------------------------------------------------ | --------- |
| 1   | 0004 preserves business rows and function OID                                  | PASS      |
| 2   | 0003 source/history checksum unchanged                                         | PASS      |
| 3   | effective ACLs deny PUBLIC app inherited roles and table/column writes         | PASS      |
| 4   | valid signed Better Auth session reads persisted verified recipient            | PASS      |
| 5   | valid invitation preview remains authorized                                    | PASS      |
| 6   | application use case rejects valid session and token without repository access | PASS      |
| 7   | direct Server Action and browser/environment flags cannot bypass block         | PASS      |
| 8   | direct repository call rejects SQL acceptance                                  | PASS      |
| 9   | SQL denial: recipient valid hash and session                                   | PASS      |
| 10  | SQL denial: owner forged actor context                                         | PASS      |
| 11  | SQL denial: outsider mismatched email                                          | PASS      |
| 12  | SQL denial: malformed hash                                                     | PASS      |
| 13  | SQL denial: null arguments                                                     | PASS      |
| 14  | owner direct invocation also reaches inert body                                | PASS      |
| 15  | internal helpers cannot provide indirect acceptance                            | PASS      |
| 16  | direct membership insert and invitation update denied                          | PASS      |
| 17  | SET ROLE owner and temporary schema bypass denied                              | PASS      |
| 18  | authorization and tenant isolation after 0004                                  | PASS      |
| 19  | concurrent valid acceptances both denied on distinct backends                  | PASS      |
| 20  | acceptance denied even while organization lock is held                         | PASS      |
| 21  | delegating INVOKER wrapper cannot accept                                       | PASS      |
| 22  | delegating DEFINER wrapper cannot accept                                       | PASS      |
| 23  | overload causes migration rejection and atomic rollback                        | PASS      |
| 24  | migration removes EXECUTE from PUBLIC                                          | PASS      |
| 25  | migration removes EXECUTE from rp_validation_inherited                         | PASS      |
| 26  | migration removes EXECUTE from rp_validation_setonly                           | PASS      |
| 27  | migration revokes a delegated EXECUTE grant chain                              | PASS      |
| 28  | migration rejects indirect INSERT ON public.organization_memberships           | PASS      |
| 29  | migration rejects indirect INSERT(user_id) ON public.organization_memberships  | PASS      |
| 30  | migration rejects indirect UPDATE(status) ON public.organization_invitations   | PASS      |
| 31  | migration rejects indirect CREATE ON SCHEMA public                             | PASS      |
| 32  | privileged owner retains only intended first-organization creation             | PASS      |
| 33  | last-owner concurrent invariant remains enforced after 0004                    | PASS      |
| 34  | acceptance versus authorized revocation never consumes invitation              | PASS      |
| 35  | final catalog and snapshots show no recipient membership or leftover bypass    | PASS      |

A sessão foi persistida em `auth_sessions` e lida pela API real Better Auth com
cookie assinado por segredo sintético recém-gerado. O destinatário tinha usuário
verificado, conta Google fictícia e convite vigente com token correspondente.
O caso de uso recusou antes de chamar o repositório; a chamada direta ao repositório
também foi recusada pelo PostgreSQL.

A Server Action real foi invocada diretamente com FormData válido/adversarial.
Os adapters Next de headers/cache/redirect foram substituídos por sentinelas de
teste fora do framework; **nenhuma foi chamada**. Não é evidência HTTP ponta a ponta.

Os testes adversariais concederam privilégios somente no cluster descartável,
sob transações revertidas ou fixtures removidas. Foram exercitados PUBLIC,
herança, NOINHERIT com SET ROLE, cadeia de GRANT OPTION, grants por coluna, DDL,
overloads e wrappers invoker/definer. O catálogo final não manteve wrappers,
overloads, grants auxiliares ou vínculo do destinatário na organização convidante.

## Execuções preliminares

Cinco tentativas anteriores foram encerradas e seus clusters descartados.
A primeira tentou ler configuração de socket restrita com papel comum; três
encontraram incompatibilidades de carregamento Next/React fora do bundler; a quinta
expôs ausência de conta Google sintética no segundo OWNER da fixture de concorrência.
Foram corrigidos somente o executor/cópias/fixtures temporários. Nenhum privilégio
de produção ou arquivo de migration foi alterado para fazer testes passarem.
A tabela de resultados acima considera somente a rodada final completa.

## Evidências retidas

Relatório JSON sanitizado e executor foram retidos como artefatos locais da revisão,
fora do Git. Não contêm valores de cookies, tokens de convite, senhas ou segredos
de sessão. Segredos e credenciais sintéticos ficaram no processo/cluster
descartáveis; não há dump ou diretório PostgreSQL preparado para publicação.

- Relatório final: `postgres-results.json`, SHA-256
  `1a172d106454051f6eb15ebfc79b5a80f4203352f4cf3d5ad49390110e1280a0`.
- Executor final: `postgres-validator.mjs`, SHA-256
  `65d632e4e0d828b8fbe8c5451ce7ec82f7a5d9b7b5fdb8c21381147d75c754dd`.
- As cinco tentativas preliminares foram preservadas separadamente para não ocultar
  falhas do executor/fixtures.

## Qualidade e preparação para publicação

Comandos executados novamente em cópia limpa dos fontes, com ambiente de processo
vazio e sem arquivos dotenv. A instalação foi feita pelo lockfile no registry npm
público, sem utilizar configurações npm pessoais ou credenciais existentes.

| Comando                                      | Resultado                                        |
| -------------------------------------------- | ------------------------------------------------ |
| npm ci --ignore-scripts --no-fund --no-audit | Aprovado; 431 pacotes instalados                 |
| prettier --write nos documentos revisados    | Concluído                                        |
| npm run format:check                         | Aprovado                                         |
| npm run lint                                 | Aprovado; zero warnings do ESLint                |
| npm run typecheck                            | Aprovado                                         |
| npm test                                     | **766 testes em 35 arquivos**, todos aprovados   |
| npm run build                                | Aprovado; Next.js 16.4.5/Turbopack               |
| npm audit --audit-level=moderate             | Zero vulnerabilidades, incluindo desenvolvimento |
| npm audit --omit=dev --audit-level=moderate  | Zero vulnerabilidades de produção                |
| git diff --cached --check                    | Aprovado após atualizar o staging                |

**72 arquivos revisados preparados no staging**, conferidos byte a byte contra o
working tree. Nenhuma mudança de código foi necessária nesta rodada; os ajustes
posteriores à correção offline foram documentais. Não restaram alterações fora do
staging ou arquivos não rastreados candidatos à publicação. Nenhum commit, push,
merge ou deploy foi realizado.

O npm emitiu aviso de depreciação do ESLint 9.39.5 na instalação. Isso é uma pendência
de manutenção da ferramenta, distinta de vulnerabilidades reportadas pelas auditorias.
Nenhuma dependência foi atualizada nesta validação.

Os **766 unitários e 153 cenários/verificações integrados** são grupos separados:
**919 casos/verificações aprovados** na validação final. Os resultados das tentativas
preliminares não foram somados nem apresentados como testes adicionais aprovados.

A revisão dos candidatos à publicação não encontrou segredos reais, URLs com
credenciais, chaves privadas, dumps, sockets, logs, arquivos dotenv ou diretórios
de banco. As três ocorrências da busca por atribuições de segredos foram conferidas:
duas em `tests/fixtures/auth.ts` e uma em `tests/unit/invitation-step-up-offline.test.ts`,
todas sentinelas sintéticas de testes. Os valores não são reproduzidos no relatório.

O workflow usa permissões somente de leitura, actions fixadas por SHA completo,
checkout sem persistência de credenciais e variáveis de segredos vazias. Não há
`pull_request_target`, deploy ou permissões de escrita introduzidas.

## Limitações e riscos residuais

- A substituição dos cinco identificadores de banco valida a lógica/ACLs em alvo
  renomeado; não equivale à execução literal de 0001–0003 contra `routepay_dev`.
  Não foi verificada a configuração de nenhum cluster persistente.
- A 0004 foi validada em PostgreSQL 18.7; não foi aplicada em desenvolvimento,
  homologação ou produção. Versões antigas e bancos sem 0004 mantêm o legado.
- Não houve OAuth Google, envio de e-mails, navegação em browser ou suíte HTTP
  ponta a ponta. A fundação de prova atual de e-mail permanece offline; 0005
  continua sendo proposta, e o aceite não foi reabilitado.
- O owner e superusuários continuam administradores confiáveis capazes de alterar
  código/ACLs. O bloqueio não protege contra administradores maliciosos do banco.
- O CI executa os unitários e build; a rodada PostgreSQL descartável é evidência
  separada, não uma nova etapa automaticamente executada pelo workflow.

## Manifesto dos arquivos revisados para staging

**72 arquivos** em relação a HEAD, incluindo a própria documentação final.
O executor, seus relatórios brutos, arquivos do cluster e a cópia de build ficam fora do Git.

```text
.github/workflows/ci.yml
README.md
db/migrations/0003_organization_members.sql
db/migrations/0004_block_invitation_acceptance.sql
docs/architecture/authentication.md
docs/architecture/foundation.md
docs/architecture/invitation-email-proof.md
docs/architecture/invitation-identity-freshness.md
docs/architecture/invitation-step-up-offline.md
docs/architecture/organization-members.md
docs/architecture/organizations.md
docs/testing/final-validation-20261221.md
docs/testing/invitation-acceptance-lockdown.md
docs/testing/organization-members-integration.md
docs/testing/organizations-integration.md
package-lock.json
package.json
scripts/database.mts
scripts/integration-cli.mts
scripts/migration-connection.mts
scripts/test-organization-members.mts
scripts/test-organizations.mts
src/app/(auth)/invitations/accept/page.tsx
src/app/(dashboard)/dashboard/organizations/[organizationId]/members/loading.tsx
src/app/(dashboard)/dashboard/organizations/[organizationId]/members/page.tsx
src/app/(dashboard)/dashboard/organizations/[organizationId]/page.tsx
src/modules/organizations/application/email-proof-contracts.ts
src/modules/organizations/application/email-proof-use-cases.ts
src/modules/organizations/application/member-access.ts
src/modules/organizations/application/member-repository.ts
src/modules/organizations/application/member-use-cases.ts
src/modules/organizations/domain/email-proof.ts
src/modules/organizations/domain/errors.ts
src/modules/organizations/domain/invitations.ts
src/modules/organizations/domain/member-permissions.ts
src/modules/organizations/domain/permissions.ts
src/modules/organizations/infrastructure/email-proof-secrets.ts
src/modules/organizations/infrastructure/invitation-tokens.ts
src/modules/organizations/infrastructure/postgres-member-repository.ts
src/modules/organizations/presentation/accept-invitation.tsx
src/modules/organizations/presentation/email-proof-messages.ts
src/modules/organizations/presentation/invitation-admin.tsx
src/modules/organizations/presentation/invitation-flow.ts
src/modules/organizations/presentation/invitation-fragment.ts
src/modules/organizations/presentation/member-actions.ts
src/server/authorization/organization-members.ts
tests/fixtures/auth.ts
tests/fixtures/email-proof.ts
tests/integration/member-contract.ts
tests/integration/member-owner-race.ts
tests/integration/member-runtime.ts
tests/integration/member-structure.ts
tests/integration/members.ts
tests/offline/google-invitation-step-up.ts
tests/unit/database-cli.test.ts
tests/unit/database-migrations.test.ts
tests/unit/email-proof.test.ts
tests/unit/invitation-acceptance-lockdown.test.ts
tests/unit/invitation-step-up-offline.test.ts
tests/unit/member-integration-safety.test.ts
tests/unit/member-owner-race.test.ts
tests/unit/member-structure.test.ts
tests/unit/migration-connection.test.ts
tests/unit/organization-members-actions.test.ts
tests/unit/organization-members-composition.test.ts
tests/unit/organization-members-domain.test.ts
tests/unit/organization-members-flow.test.ts
tests/unit/organization-members-render.test.ts
tests/unit/organization-members-repository.test.ts
tests/unit/organization-members-sql.test.ts
tests/unit/organization-members-use-cases.test.ts
tests/unit/organizations-domain.test.ts
```
