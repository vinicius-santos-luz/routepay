# Membros e convites — segunda entrega preparada

Atualização: **21/12/2026**. Listagem de membros e ciclo de convites preparados;
**aceite incondicionalmente negado na ação e no caso de uso**. `0001`/`0002`/`0003`
permanecem imutáveis. A `0004_block_invitation_acceptance.sql` foi aplicada e validada
somente em cluster temporário descartável, sem `routepay_dev`. Não foi aplicada em
bancos permanentes. Ela fecha a função SQL legada; a futura persistência
da prova de e-mail fica reservada à `0005`.

Os relatórios históricos de 52 cenários `0001`/`0002` e 66 da `0003` foram consultados
na correção offline. A validação posterior repetiu essas suítes e aprovou 35
verificações após `0004`, em PostgreSQL 18.7 descartável. As adaptações restritas de
nome de banco/transporte, evidências e limites estão no
[relatório final](../testing/final-validation-20261221.md). Isso não demonstra o estado
atual de nenhum cluster permanente. O
[guia de integração isolada](../testing/organization-members-integration.md)
documenta pré-verificações, barreiras, credenciais em memória, cenários, relatório
e resíduos de fixtures para execução futura autorizada em `18/routepay_test`.

**Bloqueio de segurança para aceitação real:** ainda não existe prova atual de
identidade/e-mail Google vinculada à aceitação. `email_verified` persistido e a
existência de conta Google não bastam para esse fim. A proposta de solução está em
[evidência atual de identidade](invitation-identity-freshness.md). Não utilizar
convites reais nem considerar `0003` suficiente para remover esse bloqueio.
Nenhuma variável de ambiente, campo do navegador ou chamada direta à ação libera
o aceite. Não foi implementada verificação fresca de provedor ou entrega de e-mail.

## Decisões e arquitetura

- Preservar Next.js App Router, Better Auth, suas opções, o pool, o wrapper
  transacional, a política de destinos e os SQLs imutáveis `0001`/`0002`.
- `domain/invitations.ts`: entrada de e-mail, papéis, token e estados; sem Node/Next.
  `domain/member-permissions.ts`: matriz pura com negação por padrão.
- `application/member-access.ts`: capacidade criada somente pelo leitor de sessão.
  `member-use-cases.ts`: entradas revalidadas e contratos de repositório/tokens.
- `infrastructure/postgres-member-repository.ts`: parâmetros SQL, DTOs mínimos e
  mesma transação/pool da fundação. `invitation-tokens.ts`: CSPRNG e SHA-256 nativos.
- `server/authorization/organization-members.ts`: identidade e e-mail derivados
  exclusivamente de `getSessionState()`, nunca de campos enviados pelo navegador.
- Server Actions de criação, revogação e consulta; a ação de aceite só recusa. GET nunca aceita
  convite. Página de membros em `/dashboard/organizations/[organizationId]/members`
  e entrada de convite em `/invitations/accept`.
- `presentation/invitation-flow.ts`: estado por página, geração de navegação,
  descarte de respostas antigas e snapshots sem token; integrado por
  `useSyncExternalStore`. `invitation-fragment.ts` captura a montagem e `hashchange`,
  limpa o fragmento e remove listeners no desmontar. Não armazena tokens globalmente.
- Priorizar listagem e convites seguros, conforme a alternativa de escopo aprovada.
  **Não expor alteração de papéis, remoção, suspensão ou readmissão de membros.**
  Essas operações exigem auditoria de alterações e validação concorrente específica.
  Não modificar silenciosamente um vínculo existente durante aceitação.
- Sem dependências, serviços pagos, envio automático de e-mail ou operações financeiras.

## Matriz efetivamente implementada

Todas as operações exigem sessão válida, e-mail verificado e conta Google
persistida correspondente. Operações administrativas exigem organização `ACTIVE`
e membership `ACTIVE`; OWNER de organização inativa mantém apenas a consulta básica
da fundação, sem acesso às novas rotinas.

| Operação                       | OWNER                | ADMIN                        | OPERATOR    | Sem vínculo ativo |
| ------------------------------ | -------------------- | ---------------------------- | ----------- | ----------------- |
| Listar membros                 | Sim                  | Sim                          | Sim         | Não               |
| Convidar OWNER/ADMIN           | Sim                  | Não                          | Não         | Não               |
| Convidar OPERATOR              | Sim                  | Sim                          | Não         | Não               |
| Listar convites pendentes      | Todos da organização | Apenas próprios, de OPERATOR | Não         | Não               |
| Revogar convites               | Todos da organização | Apenas próprios, de OPERATOR | Não         | Não               |
| Aceitar convite                | Bloqueado            | Bloqueado                    | Bloqueado   | Bloqueado         |
| Alterar papéis/remover membros | Não exposto          | Não exposto                  | Não exposto | Não               |

O modelo legado da `0003`, descrito abaixo para revisão e regressão, previa uma
exceção à exigência de membership prévia: o convite
vigente, ligado ao e-mail da identidade verificada, autoriza criar **um novo**
vínculo. Nenhum vínculo `ACTIVE`, `SUSPENDED` ou `REMOVED` pode ser substituído ou
reativado por esse caminho. O papel vem do registro imutável do convite.
Revalidar também o criador: precisa continuar ativo e autorizado a conceder aquele
papel no momento da consulta e da aceitação. Um ADMIN nunca concede OWNER/ADMIN.
Esse modelo não comprova titularidade atual e não é mais executado pelo caso de uso.

## Identidade Google e limite de confiança

A sessão é consultada no servidor, sem cache de cookie ou fallback. O e-mail
enviado como argumento às funções vem dessa sessão. A `0003` exige novamente
`auth_users.email_verified`, igualdade do e-mail normalizado e uma conta
`auth_accounts.provider_id = 'google'` com identificador não vazio.

Não se aceita um campo `emailVerified` enviado pelo formulário. Na versão instalada
do Better Auth, o campo de schema tem `input: false`, o provider Google mapeia
`user.email_verified`, `/update-user` rejeita alteração de e-mail e `changeEmail`
está desabilitado por padrão. O RoutePay não habilita senha, linking ou outros
providers. Testes offline verificam esses contratos; alterações na configuração,
biblioteca, plugins ou caminhos de escrita exigem nova revisão desta evidência.
Não se lê, decodifica ou considera um ID token sem verificação como prova alternativa.

Isso depende da integridade do servidor, do adapter e dos registros de identidade.
**Custom GUC não autentica usuários.** Quem possui a credencial `routepay_app`
pode falsificar o contexto e, com os privilégios do adapter, adulterar identidades.
RLS não corrige esse comprometimento. Não existe prova criptográfica independente
de login Google dentro do PostgreSQL, nem se afirma que existência de conta Google
isoladamente prova posse atual do e-mail. A evidência é o fluxo Google validado
pelo Better Auth, combinado com sessão, e-mail não editável e conta persistida.
Não foi implementado step-up/MFA ou revalidação do provedor a cada aceitação;
por isso o aceite real está negado. O bloqueio no banco só passa a valer após
aplicação autorizada da `0004`, realizada apenas no ambiente descartável de validação.

Fontes primárias: [usuários e alteração de e-mail Better Auth](https://better-auth.com/docs/concepts/users-accounts),
[provider Google](https://better-auth.com/docs/authentication/google), e código
instalado em `@better-auth/core/dist/db/get-tables.mjs`,
`@better-auth/core/dist/social-providers/google.mjs`,
`better-auth/dist/oauth2/link-account.mjs` e `better-auth/dist/api/routes/update-user.mjs`.

## E-mails, token e fluxo de navegação

- E-mail: `trim()` ECMAScript e lowercase integral, conforme a identidade Better Auth.
  Primeiro remove os espaços nas extremidades segundo ECMAScript, inclusive os
  delimitadores Unicode já aceitos, como NBSP/BOM. **Depois exige que todo o corpo
  resultante seja ASCII, antes de converter para minúsculas**: U+212A, letras
  fullwidth, caracteres combinantes ou de formatação no endereço são rejeitados.
  MVP aceita apenas dot-atom ASCII, local até 64 caracteres, endereço até 254 e
  labels de domínio até 63. Não aplica NFC/IDNA, não aceita SMTPUTF8 ou local quoted.
  Não remove pontos ou sufixos `+`, nem equipara aliases do Gmail. A normalização
  acontece no servidor; SQL exige a forma canônica ASCII com collation C.
- Token: `randomBytes(32)`, 256 bits de entropia, base64url de 43 caracteres. Banco
  recebe apenas SHA-256 hexadecimal; não há endpoint para recuperar o texto claro.
  Um hash não substitui alta entropia; a consulta indexada não promete tempo constante.
- Emissão não consulta a existência de conta do destinatário. Somente criador
  autorizado recebe o token, uma vez após COMMIT. Ocultar o link desmonta o estado
  do formulário; não há armazenamento em cookies, localStorage ou sessionStorage.
  Strings JavaScript e memória do navegador não oferecem apagamento físico garantido.
- Link manual: `/invitations/accept#token=...`. Fragmento não é enviado no HTTP ou
  Referer. A página usa `no-referrer`, `noindex` e renderização dinâmica; não há
  analytics ou pré-visualização com dados do convite. O efeito de hidratação remove
  o fragmento com `history.replaceState` antes de enviar o token em POST por ação.
  Navegação que muda apenas o fragmento também é processada por `hashchange`;
  cada captura reinicializa consulta, confirmação e resultado. Respostas de gerações
  anteriores são ignoradas. Os formulários são POST, sem aceitação automática.
  Trocar o link não cancela uma requisição já enviada nem desfaz um COMMIT anterior.
  Não usar query string, redirect/callback OAuth, logs ou telemetria para o token.
- Sem sessão, a página limpa o fragmento e orienta login com Google. Depois de
  autenticar, o destinatário precisa reabrir o link original; o token não atravessa
  OAuth. Com sessão, há consulta explícita e aviso de aceite indisponível, sem botão de aceite.
  Atualizar a página perde o token em memória; é preciso reabrir o link recebido.
- Nenhum GET consome convite. Scanners de link sem sessão/e-mail correspondente
  não obtêm seus detalhes. Consulta só devolve nome da organização, papel e prazo
  depois de validar destinatário; e-mail e lista de membros não são expostos nela.
- Fragmento ainda pode aparecer inicialmente no histórico/sincronização do navegador,
  em extensões, screenshots e no canal manual de compartilhamento. Sem JS/hidratação,
  o fragmento não é limpo. XSS ou comprometimento do dispositivo pode ler a memória.
  Nunca encaminhar links reais a sistemas de relatório. HTTPS é obrigatório antes
  de uso fora do desenvolvimento local; esta entrega não configura produção.

## Modelo e transações de 0003

Esta seção descreve o SQL legado imutável para regressão de integridade e concorrência.
A `0004` substitui apenas a função de aceite por recusa fixa; não cria vínculos,
altera papéis ou relaxa triggers, constraints, unicidades ou RLS.

Uma nova tabela `organization_invitations`, com UUID PK, FK organização/criador,
`recipient_email`, `role`, `token_hash UNIQUE`, `status`, `created_at`, `expires_at`,
`accepted_at/by_user_id/membership_id` e `revoked_at/by_user_id`. FKs usam RESTRICT.
Índice único parcial `(organization_id, recipient_email) WHERE status='PENDING'`;
índices de listagem e de FKs. Aceitação referencia membership única; trigger
confere organização, usuário, papel e estado ativo do vínculo criado.

Estados: somente `PENDING → ACCEPTED/REVOKED/EXPIRED`; terminal é imutável. Identidade,
destinatário, criador, hash, papel e prazo são imutáveis. DELETE físico é negado.
CHECKs associam campos terminais ao estado e limitam a validade a 72 horas exatas.
Expiração é efetiva pelo relógio em todas as consultas/aceitações, mesmo se a linha
ainda disser `PENDING`. Ao emitir substituto, o pendente vencido daquele e-mail é
materializado como `EXPIRED` na mesma transação. Não existe job de limpeza nesta etapa.

Mutações bloqueiam organização primeiro e convite depois; aceitação insere o vínculo
apenas após revalidar prazo, destinatário e autoridade do criador sob esses locks.
O lookup inicial do hash descobre só o pai, sem autorizar ou bloquear convite antes
dele. Não se adquire lock de uma membership existente nesta entrega. Os triggers
e a serialização no pai de `0002` permanecem intactos: nenhuma rotina remove ou
rebaixa OWNER. Futuras operações devem bloquear pais, depois filhos em ordem UUID,
revalidar autoridade e testar preservação do último OWNER sob concorrência.

Aceitação e criação do vínculo são atômicas na transação existente. Aceitação
repetida, inclusive pela mesma pessoa, devolve erro genérico: não cria novo vínculo.
Revogação já concluída pode ser repetida por quem ainda estiver autorizado.
Criação não tem retry/idempotência automática; conflito pendente requer inspeção
ou revogação. A invalidação do cache acontece depois do sucesso confirmado:
se `revalidatePath` falhar, a ação preserva token/identificador/sucesso e retorna
apenas aviso sanitizado para atualizar a listagem manualmente, sem logs de tokens.
Se COMMIT perder resposta ou a entrega HTTP falhar após sucesso, o token ainda pode
não chegar ao criador, mas o convite pode existir: consultar pendentes, revogar e
emitir novo. Não repetir cegamente nem prometer recuperação automática.

Listagens limitam a 100; convites vigentes limitados a 100 por organização.
Paginação, quotas por usuário, rate limiting distribuído, auditoria, retenção,
administração de membros e entrega de e-mail seguem pendentes.

## Privilégios e RLS

A aplicação mantém as ACLs de `0001`/`0002`. Não recebe SELECT ou DML direto na
nova tabela. RLS habilitada com política restritiva `false` para todos os comandos.
Na `0003`, funções internas sem EXECUTE para app/PUBLIC; seis funções públicas com EXECUTE
somente para `routepay_app`: listar membros, criar/listar/revogar convite e
consultar/aceitar convite. Não retornam hash ou tokens persistidos.

Após a `0004`, o aceite é SECURITY INVOKER com corpo que só lança `42501`, inclusive
para owner/wrappers. Revogam-se EXECUTE de PUBLIC, app e demais grantees, com CASCADE
de grant chains; a assinatura e seu OID são preservados. O catálogo deve negar
EXECUTE efetivo de não administradores, acesso ao owner por membership/SET ROLE,
escrita direta por tabela/coluna e DDL por roles acessíveis à app. Overloads e entradas
SECURITY DEFINER acessíveis fora das seis rotinas conhecidas exigem revisão e abortam
a instalação. Criar organização e seu primeiro OWNER continua autorizado pela `0002`.
O owner e superusuários continuam capazes de alterar código/ACLs; não são uma
fronteira protegida contra administradores do banco.

Funções expostas e trigger usam SECURITY DEFINER por necessidade de atravessar
RLS do próprio vínculo e operar sem DML direto. Têm `search_path=pg_catalog,pg_temp`,
objetos qualificados, SQL estático e autorização explícita. Helpers invoker executam
com os direitos do definer chamador. Proprietário/migrator continua confiável;
não FORCE RLS, não remover triggers, não conceder DDL/GRANT ALL ao app.
Um bloco final rejeita privilégios efetivos herdados incompatíveis.

Referências: [SECURITY DEFINER e privilégios PostgreSQL 18](https://www.postgresql.org/docs/18/sql-createfunction.html),
[ordem de locks e deadlocks](https://www.postgresql.org/docs/18/explicit-locking.html),
[políticas RLS](https://www.postgresql.org/docs/18/ddl-rowsecurity.html).

## Verificação offline e plano de validação real

Unitários verificam matriz, entradas adversariais/Unicode, claims não editáveis,
geração/hash, fragmento, ações, projeções, rollback, perda de conexão, respostas
concorrentes simuladas e contrato estrutural do SQL. **Mocks e inspeção textual não
comprovam sintaxe executável, constraints, ACLs, RLS ou concorrência PostgreSQL.**
Nenhum teste HTTP completo foi acrescentado ou alegado nesta entrega.

Antes de qualquer execução futura, obter autorização específica:

O roteiro abaixo é o baseline histórico da `0003`. Seu runner rejeita histórico
com `0004` antes das fixtures, e os testes SQL de integridade/concorrência foram
preservados. Após `0004`, validar a recusa com credenciais sintéticas e snapshots
sem mudança de convite/vínculo, incluindo wrappers e tentativas de grants indiretos;
não readicionar permissões nem remover `0004` para fazer o baseline passar.

1. Revisar o SQL `0003`, funções definer, permissões e hashes imutáveis anteriores.
   Registrar checksum revisado da nova migration sem escrever no histórico à mão.
2. Identificar exclusivamente `127.0.0.1:5433/routepay_dev`, cluster `18/routepay_test`,
   PostgreSQL 18.6 UTF-8, migrator/app separados e sem privilégios administrativos.
   Manter a política de destinos intacta e nenhuma conexão/fallback para 5432.
3. Aplicar a migration apenas nessa instância isolada, pelo executor existente e
   com autorização separada. Conferir histórico/checksums, oitava tabela, funções,
   política restritiva, grants efetivos e negação de acesso direto/hash.
4. Preparar executor de integração da segunda entrega com a mesma barreira de
   destino e canal protegido do primeiro. O executor anterior espera a fundação;
   não presumir que seus 52 cenários validem `0003` ou relaxar suas pré-condições.
5. Validar fixtures Google fictícias verificadas/não verificadas, sessões e conta
   ausente, e-mails diferentes, aliases distintos, Unicode inválido, emissor
   suspenso/rebaixado e organização inativa. Testar todas as combinações da matriz,
   ausência/contexto GUC inválido e acesso entre organizações.
6. Duas conexões reais: aceitação dupla, aceitar versus revogar, emitir duplicado,
   convite expirando durante operação, membro já existente, rollback após inserir
   vínculo, lock timeout/deadlock e limpeza do pool. Exigir exatamente um resultado
   válido, sem estado parcial. Repetir invariantes do último OWNER de `0002`.
7. Validar HTTP autenticado, CSRF, login/reabertura, token fora de URL de requisições,
   logs/Referer/cache, erros e ausência de conta enumerável; revisar teclado, foco e
   larguras 375/768/1440 px. Não usar convites reais em capturas/relatórios.
8. Somente após aprovação das evidências e nova autorização, considerar aplicação
   em desenvolvimento `18/main:5432`. Aceitação de convites reais depende também de
   resolver o bloqueio de frescor de identidade. Não há aprovação para produção nesta entrega.
