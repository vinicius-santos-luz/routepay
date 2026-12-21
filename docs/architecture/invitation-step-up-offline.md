# Etapa A — viabilidade offline de identidade recente para convites

Registro original: **09/11/2026**. Conclusão histórica: VIÁVEL COM DEPENDÊNCIAS EXTERNAS.
Atualização em **21/12/2026**: ação e caso de uso recusam aceite; a `0004` preparada
fecha a função SQL legada e foi validada somente em cluster descartável, sem aplicação
em bancos permanentes; ver [relatório final](../testing/final-validation-20261221.md). O desenho futuro de prova passa a
`0005`. Ver [estado e evidências](../testing/invitation-acceptance-lockdown.md).
É viável desenhar uma barreira que negue aceitação sem evidência adequada. Ainda
não foi demonstrado que o projeto Google possa fornecer essa evidência, nem que
o fluxo seja utilizável para contas com sessão Google antiga. Não iniciar a
implementação definitiva ou liberar convites reais com base nesta prova.

## Escopo e estado observado

Better Auth e `@better-auth/core` instalados: **1.7.18**; Next.js: **16.4.5**.
Foram examinados código, tipos e documentação públicos; nenhum segredo ou
configuração da conta Google foi consultado. A informação de 66 cenários reais
aprovados no cluster isolado vem do contexto confirmado pelo responsável; esta
etapa não executou PostgreSQL ou a suíte real. Naquele registro, `0003` constava apenas em `18/routepay_test:5433`, e o
desenvolvimento `18/main:5432/routepay_dev` com `0001`/`0002`. Isso não é consulta
atual dos clusters. Em 21/12/2026 foi localizado o relatório histórico de 66 cenários,
sem timestamp de execução; nenhum banco foi consultado.

Este estudo complementa a [proposta anterior](./invitation-identity-freshness.md)
com as decisões de produto aprovadas para a Etapa A: Better Auth mantém login e
sessões; step-up separado exige `auth_time` recente, vínculo exato e consumo
atômico; somente Gmail/Workspace com autoridade comprovada; negar terceiros.
Nada disso foi conectado ao caminho de aceitação existente.

## Evidência Google e distinção entre norma e implementação

**Documentado pelo Google:** solicitar
`claims={"id_token":{"auth_time":{"essential":true}}}` na autorização.
A presença do campo depende também da configuração do projeto. O parâmetro
`claims` não garante entrega: campo ausente deve negar a operação. A lista de
parâmetros do Google não documenta `max_age`; os valores documentados de `prompt`
são `none`, `consent` e `select_account`. Não interpretar consentimento ou escolha
de conta como autenticação recente.
[Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect#authenticationuriparameters).

**Dependência externa concreta:** o guia Security bundle exige aplicativo
publicado, status de verificação **Verified** e a opção **Session age claims**
habilitada em **Settings → Advanced Settings**. O guia distingue a sessão Google
da sessão da aplicação e afirma que Google não suporta solicitações de
reautenticação da conta. `auth_time` descreve o login Google naquele dispositivo/
navegador, não o instante de emissão do ID token. Uma sessão antiga pode impedir
o uso do convite mesmo após novo consentimento.
[Google Security bundle, Setup e Authentication time](https://developers.google.com/identity/siwg/security-bundle).

Não foram verificadas publicação, verificação, disponibilidade dessa opção,
habilitação ou retorno de `auth_time` no projeto atual: **NÃO VERIFICADO**.
Não alterar Google Cloud, publicar aplicativo ou exigir cartão nesta etapa.
As fontes consultadas não comprovam disponibilidade da configuração para este
projeto sem requisitos adicionais; não prometer habilitação gratuita garantida.
Publicação no provedor também exige autorização própria, ainda que não seja
deploy do RoutePay. O caráter Early Access da documentação adiciona dependência
de disponibilidade e manutenção.

**Normativo OIDC:** `max_age`, quando suportado e usado, exige `auth_time`; isso
não comprova suporte no Google. OIDC define validações de issuer, audience,
assinatura, nonce e subject. UserInfo deve corresponder exatamente ao `sub` do ID
token. Resposta JSON UserInfo é normalmente autenticada por TLS, não por assinatura
JWT. A política do RoutePay exige mais: campo recente obrigatório e negação em
qualquer ausência/inconsistência.
[OpenID Connect Core, Authentication Request e UserInfo](https://openid.net/specs/openid-connect-core-1_0.html#AuthRequest).

**Decisão de segurança proposta:** código de autorização com PKCE S256, state e
nonce independentes, gerados por CSPRNG. A recomendação de PKCE para clientes
confidenciais e a validação estrita de redirecionamentos estão alinhadas ao
[RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1).
Não usar implicit flow ou criar um protocolo JWT/OIDC próprio.

## Matriz de viabilidade e Better Auth efetivamente instalado

As referências `node_modules/` abaixo são evidências locais da versão instalada,
não contratos estáveis a serem importados por caminhos internos em produção.

| Alternativa                                 | Evidência concreta                                                                                                                                                                                           | Viabilidade / limite                                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| OIDC dedicado, sem criar sessão Better Auth | Novo módulo pode consultar sessão/conta existentes e validar autorização separada                                                                                                                            | Recomendado; assinatura/JWKS, transporte, armazenamento e HTTP ainda não implementados; depende de `auth_time` disponível |
| `signInSocial` com parâmetros adicionais    | `core/dist/social-providers/google.mjs:58–88` encaminha `additionalParams`; teste offline confirma `claims` e PKCE                                                                                           | Reutiliza login, pode criar/substituir sessão; não é prova vinculada ao convite                                           |
| Nonce no provider Google atual              | Mesmo método não encaminha `idTokenNonce`; `core/dist/oauth2/create-authorization-url.mjs` reserva `nonce`; `better-auth/dist/oauth2/state.mjs:15` depende de `requiresIdTokenNonce`, ausente nesse provider | Não basta adicionar nonce a `additionalParams`; exige revisão relevante se escolhido                                      |
| `getAccessToken`                            | `better-auth/dist/api/routes/account.mjs:307–343,416` exige seleção explícita; `accountId` é ID da linha Better Auth, não `sub`; com headers valida sessão                                                   | Útil para UserInfo complementar; token pode estar expirado/indisponível sem refresh; não comprova login recente           |
| `accountInfo` / Google `getUserInfo`        | `account.mjs:615` chama provider; `google.mjs:118–136` usa `decodeJwt` no ID token persistido, sem consulta UserInfo                                                                                         | Inadequado como prova fresca isolada; teste sintético demonstra decodificação sem verificação nessa função                |
| Hooks / `user.validateUserInfo`             | Tipos instalados em `core/dist/types/init-options.d.mts`; callback usa `oauth2/link-account.mjs`                                                                                                             | Pontos existentes, mas não fornecem automaticamente desafio/prova/consumo; alterar login principal não autorizado         |
| Generic OAuth plugin                        | `better-auth/dist/plugins/generic-oauth/index.mjs:192,235,268–276` suporta nonce/JWKS no fluxo correspondente                                                                                                | Pode atender partes OIDC, mas integra login/linking; não presumir step-up sem substituir sessão                           |
| UserInfo HTTPS complementar                 | Requer token atual, endpoint fixo confiável e `sub` coincidente                                                                                                                                              | Melhora evidência de perfil; não substitui `auth_time` assinado nem prova posse de caixa externa                          |

O verificador Google instalado possui política de idade de **ID token** de uma
hora, baseada em `iat` (`google.mjs:11–34`); não é a política de cinco minutos de
`auth_time`. A análise não acusa o login existente de vulnerável: o callback recebe
código por seu fluxo próprio; a nova evidência exige um contrato diferente.

A documentação pública confirma APIs de conta e hooks, mas é evolutiva; prevaleceu
a inspeção da 1.7.18 para os detalhes acima.
[Better Auth OAuth](https://better-auth.com/docs/concepts/oauth),
[Better Auth Hooks](https://better-auth.com/docs/concepts/hooks).

O RoutePay atual confirma essas limitações em:

- `src/server/auth/options.ts`: Google online, linking desabilitado, senhas
  desabilitadas, tokens OAuth protegidos pela opção de criptografia, sessões no
  banco sem cookie cache, CSRF/origin checks preservados.
- `src/server/auth/session-policy.ts`: a projeção autenticada descarta o ID da
  sessão. O módulo futuro precisará de um contexto interno com ID/expiração,
  obtido do servidor, sem publicar cookie ou token de sessão.
- `src/server/authorization/organization-members.ts` e
  `application/member-use-cases.ts`: não há leitura de evidência recente.
- `db/migrations/0003_organization_members.sql:98–113,261–297`: identidade
  persistida e assinatura SQL legada na 0003, antes do bloqueio preparado em 0004.
  Desde 21/12/2026, ação e caso de uso negam aceite incondicionalmente; não há
  guard produtivo de prova de frescor. O bloqueio SQL só vale após aplicar a 0004.

## Fluxo proposto e fronteiras de confiança

1. O navegador remove o fragmento do convite como já previsto. Um POST explícito,
   protegido por CSRF e origem, solicita step-up. Nenhum GET aceita convite.
2. Servidor consulta sessão Better Auth válida, usuário, conta Google vinculada
   e convite autorizado. Não aceita IDs de identidade do formulário como prova.
   Cria desafio com sessão, usuário, ID da linha da conta, `sub`, organização,
   convite e destinatário canônico; fixa versão da política e callback exato.
3. Gerar state/nonce independentes com pelo menos 256 bits de entropia; gerar
   verifier PKCE compatível com S256. Guardar hashes de correlação e proteger o
   verifier recuperável no servidor. State é opaco, sem e-mail ou token do convite.
   Autorizar apenas endpoints Google fixos obtidos da documentação/Discovery
   confiável; nenhuma URL vem do usuário. Usar escopos `openid email`, sem pedir
   refresh token ou outros acessos para essa prova.
4. Navegador visita autorização e retorna ao callback dedicado, ainda proposto,
   diferente de `/api/auth/callback/google`. Callback não cria usuário, vincula
   conta ou substitui sessão Better Auth. Revalidar sessão/vínculo; reivindicar
   state uma única vez antes da troca do código. Sessão perdida ou trocada nega.
5. Adapter OIDC futuro valida assinatura RS256 com chaves Google confiáveis e
   rotação/JWKS, issuer, audience e azp, exp/iat/nbf, nonce, `auth_time`, `sub` e
   e-mail. Nunca buscar chaves por `jku`/URL arbitrária do JWT. Não expor payload
   decodificado como prova antes da validação. Falhas externas negam a operação.
6. Se adotado UserInfo complementar, consultar somente endpoint oficial confiável
   por HTTPS/Bearer no servidor, timeout e sem redirects arbitrários; exigir sub,
   e-mail e verificação coerentes com ID token. Não prolongar frescor com a consulta.
7. Registrar evidência mínima vinculada, sem duplicar tokens OAuth. Redirecionar
   para URL limpa, sem prova secreta na query. Callback não concede membership.
8. Exigir confirmação separada por POST. Na mesma transação, revalidar sessão,
   conta, convite, organização e autoridade do emissor; conferir prazo novamente
   após locks; consumir prova e criar membership/aceitar convite atomicamente.
   Rollback deve desfazer consumo. Estado incerto de COMMIT não autoriza retry cego.

Navegador e entrada HTTP são não confiáveis; dados de identidade vêm da sessão e
da conta consultadas no servidor; claims só se tornam evidência após validação
criptográfica pelo adapter futuro. PostgreSQL valida vínculo/consumo, não a
assinatura Google. Google e banco não participam de transação distribuída: mudanças
no provedor após a prova permanecem risco limitado pela janela curta.

## Política de identidade, tempo e replay

Exigir `email_verified` booleano verdadeiro. Google documenta autoridade sobre
Gmail; para Workspace exigir `hd` validado, além da verificação. E-mail externo sem
essa autoridade é negado, mesmo com verificação histórica verdadeira. Não inferir
Workspace pelo domínio informado pelo usuário.
[Google ID token, autoridade do e-mail](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).

Reutilizar política ASCII antes de lowercase e trim das extremidades, preservando
pontos e `+`. Não aplicar equivalências Gmail. `sub` é estável e deve coincidir
exatamente com a conta vinculada, independentemente de e-mail. Se e-mail atual
divergir do persistido, negar e exigir reconciliação separada, sem merge automático.
Aliases Workspace podem ter domínio diferente de `hd`; eventual lista de domínios
empresariais permitidos seria uma política adicional, ainda não implementada.

Política temporal proposta para revisão: desafio de até 300 segundos; prova nunca
além de 300 segundos desde `auth_time`, e limitada também por expiração do desafio,
sessão, convite e ID token. Não renovar cinco minutos quando o callback chega.
No limite de expiração, negar. Tolerar até 30 segundos para relógio futuro e ordem
auth_time/iat; não usar tolerância para estender expiração. Exigir `iat` compatível
com emissão durante o desafio; `iat` recente não substitui `auth_time`. Esses
limites são política RoutePay proposta, não uma promessa do Google.

Invalidar desafio/prova com troca/revogação da sessão, desvinculação da conta ou
novo desafio que substitua o anterior. Definir comportamento entre abas para não
consumir prova de convite anterior. State/código e prova têm consumos separados:
o primeiro impede callback duplicado, o segundo impede aceitação repetida.
Nenhum segredo em localStorage, cookies legíveis por JS, logs, RSC ou telemetria.

## Ameaças e controles obrigatórios para a Etapa B

| Ameaça                                          | Controle proposto / limitação                                                                                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CSRF de início/aceitação; callback forjado      | POST + origem/CSRF, state por desafio e sessão, nonce validado, PKCE S256                                                                                           |
| Mix-up, callback aberto, código injetado        | Issuer/endpoints/client ID/callback fixados; código vinculado ao verifier; allowlist de algoritmo                                                                   |
| Troca de conta/IDOR multiempresa                | Reconsultar sessão e conta servidor-side; sub exato; vínculo usuário/organização/convite; revalidar regras empresariais                                             |
| E-mail antigo ou caixa externa transferida      | Claims atuais assinadas, autoridade Gmail/Workspace; divergência local nega; terceiros bloqueados                                                                   |
| Token novo com autenticação antiga              | `auth_time` obrigatório independente de `iat`; negar ausente, antigo ou incompatível                                                                                |
| Replay/duas aceitações/revogação concorrente    | Consumos únicos e transação SQL com locks ordenados; testes reais futuros necessários                                                                               |
| Sessão revogada durante callback/espera de lock | Revalidar antes de registrar/consumir; coordenar locks com logout e unlink                                                                                          |
| Vazamento de URL/referer/cache                  | Sem convite na URL OAuth; callback sem recursos terceiros; `no-store` e `Referrer-Policy: no-referrer`; limpar retorno e desabilitar logs de query                  |
| Código OAuth na query do callback               | Pode existir no code flow; remover por redirecionamento imediato; proibir registro por servidor/proxy/APM; não prometer ausência absoluta de histórico do navegador |
| Falhas/DoS no provedor/JWKS                     | Prazos e limites de tamanho/rede, cache seguro de chaves, rate limit; negar sem fallback histórico                                                                  |
| Custom GUC ou credencial app comprometida       | GUC não autentica identidade. Quem controla app/credencial pode forjar contexto e potencialmente evidência; não alegar isolamento criptográfico dentro do banco     |

Diagnósticos futuros: códigos fixos, versão da política e contadores; não registrar
claims completas, e-mail, sub, códigos OAuth, state, nonce, verifier ou tokens.
Referências internas pseudônimas também exigem controle de acesso e retenção.
Sem `amr`/política adicional não há garantia de MFA. Mesmo autenticação recente
não protege contra controle simultâneo da sessão Google e da sessão RoutePay.

## Migration 0005 futura — desenho, nenhum SQL gerado

Criar estruturas mínimas de desafios/provas com vínculo referencial à sessão,
usuário, conta, convite/organização, política, instantes, invalidação e consumo.
Persistir somente evidência mínima; definir retenção curta e limpeza restrita.
State/nonce não devem ser reutilizáveis e precisam de unicidade/hashes apropriados.
ACL/RLS devem negar acesso direto desnecessário e funções internas a PUBLIC.

A 0004 reserva-se ao bloqueio do legado e ainda exige validação/aplicação autorizadas.
A futura 0005 deverá preservar esse bloqueio e criar entrada que exija prova válida
e a consuma junto da membership.
**Revogar EXECUTE de `routepay_app` na assinatura antiga
`public.routepay_accept_invitation(text,text)`**, inclusive eventuais grants
indiretos. Guard apenas na Server Action deixaria caminho SQL antigo disponível.
O novo caminho deve manter revalidação de autoridade do emissor e invariantes do
último OWNER; não conceder DDL à aplicação ou afrouxar funções anteriores.

A `0003` já ordena organização → convite. Uma ordem candidata abrangendo novas
entidades é sessão → conta → organização → convite → prova → membership. Precisa
de revisão contra logout/unlink, FKs/cascatas e ordem usada pelo Better Auth antes
de ser fixada. Não segurar conexão/transação enquanto acessa Google. Definir
tratamento de concorrência, revogação, expiração após espera e COMMIT incerto.
Nada foi comprovado no PostgreSQL nesta etapa.

## Prova offline e limites

Arquivos criados exclusivamente para estudo:

- `tests/offline/google-invitation-step-up.ts`: avaliador puro de claims sintéticas
  e vínculos fictícios. Retorna **simulação**, não capability de autorização.
- `tests/unit/invitation-step-up-offline.test.ts`: casos adversariais de tipo,
  tempo, issuer/audience/azp/nonce/sub, e-mail/autoridade, vínculo, expiração e
  códigos sanitizados. Dois casos exercitam funções do provider instalado sem
  transporte, com `fetch` bloqueado, identificadores fictícios e ID token
  deliberadamente falso para demonstrar a limitação de `getUserInfo`.

Não há parsing/assinatura JWT ou implementação OIDC próprios, rotas, callbacks,
consumo atômico ou armazenamento novos. O avaliador não deve ser importado pelo
produto. Testar entrada marcada CONSUMED não comprova proteção concorrente.
Os testes não comprovam retorno Google, JWKS, configuração do projeto, HTTP real,
RLS, constraints, atomicidade ou funcionamento em produção.

O registro original de 09/11/2026 mencionava 670 testes unitários, incluindo 66
novos casos offline, além de formatação, lint, typecheck e build. Não há log datado
versionado dessa execução; não é evidência da correção atual nem de PostgreSQL.
Os comandos e resultados observados em 21/12/2026 ficam no
[registro de evidências](../testing/invitation-acceptance-lockdown.md).

Para implementação posterior, selecionar biblioteca OIDC aberta e mantida e
declará-la como dependência direta após aprovação. Não depender de exportações
internas ou dependências transitivas do Better Auth; nenhuma foi instalada aqui.
Não há serviço pago escolhido. Workspace só se aplica a contas que já tenham essa
identidade; o RoutePay não deve exigir contratação de Workspace. Eventual domínio,
hospedagem ou requisitos de verificação Google precisam de análise de custo antes
de aprovação, sem aceitar obrigação financeira implícita.

## Verificação futura real — requer autorização específica

1. Revisar este estudo e autorizar separadamente inspeção/configuração manual do
   projeto Google e experimento limitado com contas de teste. Não solicitar
   credenciais pelo chat. Confirmar custo zero, publicação/verificação exigidas
   e viabilidade de habilitar Session age claims; se indisponível, parar.
2. Aprovar biblioteca, callback local exato e harness separado do login principal.
   Não integrar ainda a aceitação real ou consultar PostgreSQL nesse experimento.
   Preparar observabilidade que suprima query/headers/corpos sensíveis em todas
   as camadas; evitar capturas de tela/rede que incluam códigos ou tokens.
3. Após autorização e configuração manual, usar autorização code flow com
   state/nonce/PKCE e claims essenciais, escopos mínimos e credenciais do RoutePay
   carregadas somente em memória. Nunca persistir ou exibir resposta sensível.
4. Validar criptograficamente em memória e registrar apenas códigos/booleans:
   `AUTH_TIME_PRESENT`, `SIGNATURE_VALID`, `SUB_MATCH`, `RECENT_AUTH`, por exemplo.
   Testar Gmail e Workspace controlados, sessão Google recém-estabelecida e sessão
   antiga, seleção/consentimento, recusa de consentimento e conta diferente.
   Não usar pessoas/convidados reais ou convidar alguém para uma organização.
5. Resultado esperado: autenticação antiga nega mesmo com `iat` novo;
   `auth_time` ausente/indisponível nega. Não tentar contornar com `prompt=login`,
   logout automático do Google ou nova sessão Better Auth. Sessão Google recente
   pode ser preparada pelo responsável em perfil de teste controlado, sem alterar
   a identidade RoutePay durante o desafio. Registrar limitações de usabilidade.
6. Tratar erro/replay/troca de sessão sem criar provas utilizáveis pelo produto.
   Não interpretar um único sucesso como garantia para todos os tipos de conta.
   Publicar apenas relatório sanitizado e encerrar recursos temporários autorizados.

## Critérios para iniciar a Etapa B

Recomenda-se autorizar primeiro o experimento de capacidade acima, **não iniciar
automaticamente a implementação definitiva**. A Etapa B depende de:

- Comprovar fornecimento de `auth_time` no projeto, sem custo obrigatório, e decidir
  se a restrição de sessão Google recente sem reautenticação forçada é aceitável.
- Aprovar a janela proposta (300s/30s), política de aliases/Workspace e processo
  separado para divergência de e-mail. Sem alternativa histórica de fallback.
- Aprovar biblioteca/callback, observabilidade, retenção e extensão interna do
  contexto de sessão, preservando login, linking desabilitado e ausência de senhas.
- Revisar a `0005`, fechar a assinatura antiga e testar consumo/rollback/revogação
  e locks em PostgreSQL isolado autorizado, mantendo a política de destinos.
- Testar assinatura adulterada, JWKS/algoritmos, state/nonce/PKCE, HTTP/CSRF,
  serialização, revogação de sessão, múltiplas abas, expiração e replay. Mocks
  continuam insuficientes para confirmar compatibilidade Google ou concorrência SQL.

Se os pré-requisitos Google não estiverem disponíveis, a implementação pode
continuar negando com segurança, mas **o requisito funcional fica bloqueado**.
Não substituir `auth_time` por `emailVerified`, UserInfo, nova autorização ou
desafio de e-mail sem uma nova decisão explícita de produto e segurança.
