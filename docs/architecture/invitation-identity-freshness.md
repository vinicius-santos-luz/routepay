# Convites — proposta de evidência atual de identidade Google

Atualização em **21/12/2026**: a proposta abaixo continua sem implementação produtiva.
A ação e o caso de uso agora recusam aceite incondicionalmente. A `0004` fecha o
SQL legado e foi validada somente em PostgreSQL descartável; ver
[relatório final](../testing/final-validation-20261221.md). Não houve aplicação em bancos permanentes. A persistência de prova futura passa a
`0005`. Ver [estado, evidências e limites](../testing/invitation-acceptance-lockdown.md).

**Status: bloqueio de segurança para aceitação de convites reais. Proposta para
aprovação, não implementada.** O estudo original não resolveu a
titularidade atual do e-mail. Naquele estudo não foram alterados Better Auth, configuração OAuth,
sessões, SQL ou política de destinos. Não houve leitura de credenciais, tokens
armazenados ou chamadas autenticadas ao Google.

## Evidência e por que uma correção de configuração não basta

A composição atual lê a sessão Better Auth e a `0003` compara seu e-mail com o
usuário verificado e a conta Google persistidos. São barreiras necessárias, mas
históricas. `emailVerified` não é entrada editável pelo usuário nesta configuração;
isso não o torna prova de titularidade atual.

No código instalado 1.7.18, `api/routes/callback.mjs` passa
`provider.options.overrideUserInfoOnSignIn` a `oauth2/link-account.mjs`. A atualização
do e-mail local depende dessa opção; o RoutePay não a habilita. Nova sessão não
prova que houve sincronização do endereço. Habilitar a opção automaticamente
alteraria o contrato existente de autenticação, unicidade de e-mail e conflitos
entre contas; tampouco vincularia prova recente a cada convite.

`auth.api.accountInfo` também não deve ser adotada cegamente como evidência fresca:
o handler instalado chama `provider.getUserInfo`, e o provider Google instalado
extrai o perfil por `decodeJwt(token.idToken)`. Esse método não constitui, por si
só, uma consulta atual à caixa postal/provedor nem uma nova validação criptográfica.
Nenhum token real foi lido para essa análise; a evidência é o código da dependência.

O Google documenta autoridade sobre Gmail e, com `email_verified=true` e `hd`
presente, contas Workspace. Para endereços de terceiros sem `hd`, o indicador pode
ser verdadeiro por verificação antiga, embora a titularidade da caixa tenha mudado.
Assim, até um ID token recém-emitido exige uma política de autoridade do endereço.
Referência: [verificação oficial do Google ID token](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).

## Alternativa A recomendada — desafio OIDC vinculado ao convite

Proposta de extensão relevante do fluxo de autenticação/autorização; exige
aprovação própria e revisão da integração com Better Auth antes de codificar.
Os nomes de estruturas abaixo são propostos, não APIs ou tabelas existentes.

1. Depois de uma sessão válida e da consulta autorizada do convite, iniciar um
   desafio por POST explícito. Gerar `state` e `nonce` por CSPRNG, sem colocar o
   token do convite no OAuth, em URLs, logs ou telemetria. Correlacionar o desafio
   no servidor com `auth_users.id`, a sessão atual, a conta Google selecionada e o
   UUID/hash do convite; sessão e conta nunca vêm de campos confiados ao navegador.
2. Executar nova autorização OIDC para a mesma conta. Verificar resposta e
   assinatura com mecanismo oficialmente suportado, `iss`, `aud` e `azp` quando
   aplicável, `exp`, `iat` e `nonce` esperado. Exigir `sub` idêntico ao identificador
   Google da conta vinculada, `email_verified=true` e endereço ASCII normalizado
   idêntico ao destinatário. Não aceitar simplesmente `decodeJwt`, estado do
   formulário ou os campos históricos da sessão como comprovação.
3. Política inicial proposta: aceitar prova Google apenas quando houver autoridade
   sobre o endereço, conforme Gmail/Workspace descritos pelo Google. Não equiparar
   pontos, `+` ou aliases. `hd` vem da resposta validada; um parâmetro da URL ou
   domínio de e-mail informado não prova vínculo Workspace. Para demais endereços,
   negar aceitação até existir desafio independente de posse da caixa postal.
   Essa restrição de público precisa de decisão explícita do projeto.
4. Persistir somente evidência mínima validada: usuário/sessão/conta, convite,
   `sub`, e-mail canônico, origem da evidência, instante da verificação, expiração
   e consumo. Guardar hash do segredo de correlação; não duplicar access/refresh/ID
   tokens nessa estrutura. Proposta de validade: cinco minutos, com validação de
   relógio/tolerância definidos na revisão. TTL local não substitui os checks do ID token.
5. O callback registra evidência, **não aceita o convite**. A entrada do usuário
   segue por POST com confirmação. Na mesma transação, revalidar sessão, destinatário,
   autoridade do emissor, convite e prova; consumir evidência uma única vez e criar
   o vínculo. Prova ausente, vencida, reutilizada, de outra sessão/conta/convite ou
   endereço diferente deve negar a mutação. Não atualizar silenciosamente o e-mail
   local: divergência exige resolução de identidade em fluxo separado.
6. Definir os locks sem inverter a disciplina existente: organização → convite →
   evidência vinculada → novo vínculo. Preparar migration versionada específica,
   ACLs mínimas e revisão de RLS, sem alterar `0001`/`0002`. Exigir teste PostgreSQL
   real de consumo concorrente e rollback antes de considerar esse desenho validado.

Uma nova autorização pode aproveitar a sessão Google existente: prova recente
de claims não equivale a exigir senha novamente ou MFA. Não presumir suporte a
parâmetros de reautenticação não documentados. State/nonce e validação de identidade
seguem o [OpenID Connect do Google](https://developers.google.com/identity/openid-connect/openid-connect).

## Alternativa B — UserInfo atual, com limites explícitos

Uma alternativa preserva as opções do Better Auth, mas adiciona uma nova barreira
de autorização: selecionar no servidor a conta Google vinculada à sessão, obter
access token pelo mecanismo suportado e consultar UserInfo do emissor por HTTPS,
usando somente endpoint fixado/validado na documentação Discovery oficial, sem URL
controlada pelo usuário e sem redirects arbitrários. Não implementar endpoint inventado.

Better Auth exige seleção explícita da conta: `accountId` é o ID do registro do
adapter, não o `sub` Google; `providerId` sozinho não seleciona a conta. As APIs
documentadas são `getAccessToken` e `accountInfo`; esta última tem a ressalva da
implementação Google descrita acima. Referência: [OAuth Better Auth](https://better-auth.com/docs/concepts/oauth).

Exigir resposta atual válida, `sub` correspondente, e-mail/verification e autoridade
sobre o endereço, além do mesmo vínculo curto à sessão/convite e consumo atômico
da alternativa A. Timeout, erro, ausência de token ou refresh indisponível devem
negar a operação. `accessType=online` não garante refresh token, portanto pode ser
necessário novo login. A consulta sozinha não prova autenticação interativa recente
nem posse atual de um e-mail de terceiros. Requer revisão de chamadas externas,
retentativas, limites, privacidade e correlação; não é um ajuste local transparente.

Outra alternativa futura para endereços de terceiros é um desafio de posse de
e-mail, vinculado à sessão/convite, com validade curta e uso único. Não foi escolhido
nem implementado envio automático de e-mail, fornecedor ou serviço pago.

## Critérios para desbloqueio

- Aprovar política de autoridade de endereço e alternativa de integração; não
  considerar login novamente ou `overrideUserInfoOnSignIn` isolados como solução.
- Revisar o callback/nonce e a ligação ao `sub`, usuário e sessão Better Auth. Não
  habilitar linking automático, senha ou troca silenciosa de identidade.
- Testar e-mail alterado no Google, flag local antiga verdadeira, `email_verified`
  falso, conta/sub/audience/issuer/nonce divergentes, token vencido/antigo ou
  adulterado, Gmail/Workspace/terceiros, falha de rede, replay e sessão revogada.
- Em PostgreSQL isolado autorizado, testar aceitação dupla, prova reutilizada em
  outro convite, revogação simultânea e rollback que não deixe prova consumida ou
  membership parcial. Não executar esses cenários nesta etapa.
- Validar CSRF, redirecionamentos, ausência de segredos em logs/URLs/RSC públicos,
  limites de cache e confirmação separada da aceitação por HTTP.

Até esses critérios serem satisfeitos, o aceite permanece negado na aplicação.
O bloqueio é independente de prova fornecida pelo navegador ou configuração de
ambiente. A `0004` fecha a função legada após aplicação autorizada; não implementa
prova de frescor, e a existência de `0003` não autoriza aceitação real.
