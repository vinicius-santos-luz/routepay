# Fundação offline de posse independente de e-mail

Registro original: **15/11/2026**, fundação offline sem liberação real.
Atualização: **21/12/2026**. A ação e o caso de uso agora negam aceite; a migration
`0004_block_invitation_acceptance.sql` foi validada somente em cluster descartável,
sem aplicação em bancos permanentes; ver [relatório final](../testing/final-validation-20261221.md). A proposta
de persistência abaixo passa a `0005`. Ver [evidências e limites](../testing/invitation-acceptance-lockdown.md).

O responsável confirmou que o projeto Google está em Testing e não disponibiliza
Session age claims. A estratégia desta entrega é um desafio independente enviado
ao endereço do convite, complementar à sessão Google Better Auth. Não é MFA
garantido: a mesma conta/dispositivo pode controlar Google e caixa postal.
Não se implementou envio real, adapter PostgreSQL, rotas ou Server Actions novas.

Em 15/11/2026, o contexto informado pelo responsável era `0001`/`0002` no
desenvolvimento 5432 e `0003` somente no cluster isolado 5433, com 66 cenários
aprovados. O relatório local dessa suíte foi consultado em 21/12/2026; não contém
data de execução e não comprova o estado atual. Nenhum banco foi consultado nesta correção. O estudo OIDC anterior e seus 670 testes unitários
não comprovam entrega de e-mail nem consumo atômico desta nova proposta.

## Arquitetura implementada, sem composição de produção

- `domain/email-proof.ts`: autorização com estado atual, vínculos, prazo,
  transições e tentativas; reutiliza normalização ASCII e tipos existentes.
- `application/email-proof-contracts.ts`: leitor de identidade, relógio,
  entrega independente de fornecedor, segredos, repositório transacional,
  limitação atômica de abuso e diagnósticos restritos a códigos fixos.
- `application/email-proof-use-cases.ts`: solicitação/reenvio e validação com
  aceitação na mesma unidade transacional abstrata. Sem pool ou composição real.
- `infrastructure/email-proof-secrets.ts`: CSPRNG e derivados criptográficos;
  `server-only`, sem leitura de ambiente, chave de produção ou conexão.
- `presentation/email-proof-messages.ts`: somente textos sanitizados para futura
  apresentação. Não constitui endpoint ou Server Action.
- `tests/fixtures/email-proof.ts`: provedor falso e repositório em memória,
  exclusivamente de testes; captura segredos sintéticos só em memória.
- `tests/unit/email-proof.test.ts`: testes offline desta fundação.

Não foram modificados autenticação, rotas existentes, política de destinos,
migrations `0001`/`0002`/`0003`, nem `next-env.d.ts`.

## Identidade e autorização

A prova não cria sessão nem substitui o login Google. O futuro leitor interno
deve fornecer usuário, sessão, expiração, ID da linha da conta Google, `sub`,
e-mail canônico verificado e versão da identidade. Nunca derivar esses campos do
formulário, de um booleano do navegador ou exclusivamente de custom GUC.

O repositório deve consultar novamente sessão/conta/usuário atuais e o convite,
sob a disciplina de locks; o domínio compara o resultado com a identidade lida.
Requer organização ACTIVE, convite PENDING e vigente, destinatário exato, ausência
de qualquer vínculo prévio e emissor ainda ACTIVE/OWNER, ou ADMIN para OPERATOR.
Verificações são repetidas ao validar e imediatamente antes da mutação final.
Trocas de sessão, conta, sub, endereço ou versão de identidade negam o desafio.

A verificação histórica local continua sendo pré-requisito do login existente,
não evidência independente de posse. Nesta proposta, a devolução do código enviado
à caixa exata fornece a segunda evidência. Não há restrição adicional a Gmail/
Workspace: endereços ASCII compatíveis podem ser testados, inclusive de terceiros,
pois a autoridade Google sobre o endereço deixa de ser a única evidência.
Não sincronizar ou mesclar identidades automaticamente. Não remover pontos ou
`+`, nem aplicar aliases Gmail, NFC ou IDNA.

## Criptografia e segredo em trânsito

O código é `randomBytes(32)` codificado em base64url canônico: **256 bits**, 43
caracteres. O identificador do desafio usa outra geração aleatória. Convite e
código usam gerações independentes; o código não deriva do link. Há rejeição
defensiva se o fornecedor de segredos retornar exatamente o segredo do convite.

Persiste-se SHA-256 sobre serialização ordenada com separador de finalidade/
versão, todos os vínculos e código. O segredo não é persistido pelo repositório.
Comparação de digests válidos usa `timingSafeEqual`; isso não promete tempo
constante da requisição inteira. As APIs utilizadas são documentadas pelo
[Node.js 24 Crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html).

SHA-256 é apropriado aqui pela alta entropia do código, não por ser uma senha
humana. **OTP numérico curto não está implementado nem autorizado por este
contrato.** Se escolhido depois, exige HMAC com chave exclusiva do servidor,
versionamento/rotação e gestão da chave, além de limites online; SHA-256 isolado
permitiria busca offline barata. Não reutilizar BETTER_AUTH_SECRET implicitamente.
Não foi criada variável de ambiente ou lida chave nesta entrega.

O código só passa pela memória do caso de uso e pelo port de entrega. A resposta
da solicitação não contém código, endereço, desafio ou motivo de recusa. Nenhum
código em query/fragmento, logs, cookie ou armazenamento persistente do navegador.
Futura interface usará entrada explícita e POST; a mensagem não levará o segredo
original do convite. No futuro, políticas de logs/retenção do provedor precisarão
ser auditadas; um contrato TypeScript não impede retenção pelo fornecedor.
Strings JS não têm apagamento físico garantido.

## Prazo, estados e abuso

Prazo máximo de 300 segundos, limitado pela expiração da sessão e do convite.
No limite exato ou com relógio regressivo, negar. Não renovar prazo na entrega.
Relógio é injetado; futuro banco deve conferir o prazo depois da espera de locks.

Estados: DELIVERY_PENDING → READY/INVALIDATED/EXPIRED;
READY → CONSUMED/INVALIDATED/EXPIRED/LOCKED. Estados terminais não ressuscitam.
Não existe VERIFIED independente que permita aceitar o convite em outra transação.
Consumo do código, criação da membership e aceitação do convite são uma operação
transacional no contrato. Até existir adapter revisado, só o double a executa.

Até cinco tentativas por desafio, incluindo códigos malformados. Recusas retornam
normalmente da unidade transacional para persistir a tentativa/limite: lançar
exceção para todo código errado desfaria o contador no rollback.

Política inicial, sujeita a revisão de produto, em janelas fixas de 15 minutos:

| Operação                         | Limites atômicos                                                    |
| -------------------------------- | ------------------------------------------------------------------- |
| Entrega/reenvio                  | 5 por usuário, 3 por destinatário, 30 por organização, 100 globais  |
| Reenvio do mesmo usuário/convite | Intervalo mínimo de 60s e 3 por janela, independente da sessão      |
| Validação                        | 20 por usuário e 10 por convite; contador não é zerado pelo reenvio |

Todos os buckets devem ser reservados ou recusados juntos. As chaves internas
podem conter e-mail/IDs: restringir acesso e retenção, nunca registrar como
diagnóstico. Futuro armazenamento pode usar HMAC com chave própria para pseudônimos;
um hash comum de e-mail não elimina identificação por dicionário.
Limites por origem/IP, proteção HTTP, distribuição entre instâncias e esgotamento
deliberado de quota são pendências; esta entrega não possui superfície HTTP.
Janelas fixas permitem rajadas nas bordas e não equivalem a limite deslizante.

## Entrega, reenvio e falhas

1. Transação autoriza, reserva limites e persiste desafio DELIVERY_PENDING.
   Substitui o anterior do mesmo usuário/convite/finalidade, mesmo de outra sessão.
2. Somente depois de COMMIT confirmado, o port recebe destinatário e código.
   Não manter transação aberta durante envio.
3. DELIVERED significa aceitação pelo adapter de entrega, não leitura da mensagem
   nem confirmação de posse. FAILED é falha conhecida; exceção ou estado inesperado
   são UNKNOWN, pois o provedor pode ter aceitado antes de perder a resposta.
4. Nova transação revalida e marca READY apenas o desafio ainda atual, após envio
   confirmado e dentro do prazo. Falha/UNKNOWN invalidam; pendência não é utilizável.
   Resposta tardia não reativa desafio substituído. Revogação durante o envio pode
   impedir ativação; mensagem já em trânsito não pode ser recolhida.
5. Se a reserva tiver COMMIT incerto, não enviar nem repetir automaticamente.
   Se ativação tiver resultado incerto, o desafio pode estar READY ou pendente;
   retornar resposta genérica, sem afirmar entrega/ausência de entrega.
6. Se aceitação tiver COMMIT incerto, retornar RESULT_UNKNOWN; orientar consultar
   vínculos, sem retry automático ou promessa de rollback. Falha de negócio
   anterior ao COMMIT desfaz consumo e membership na mesma unidade transacional.

Solicitações autorizadas, inválidas, recusadas ou com falha recebem exatamente
REQUEST_RECEIVED. Aceitação inválida retorna NOT_COMPLETED, sem indicar existência
da caixa/conta/convite. RESULT_UNKNOWN não revela conteúdo do banco. Não há prova
de indistinguibilidade temporal, de efeitos de entrega ou HTTP nesta etapa.

## Matriz de ameaças e controles

| Ameaça                                                       | Controle implementado / limite                                                                        |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Usar link do convite como prova independente                 | Novo código CSPRNG, finalidade/vínculo no digest; link sozinho não consome                            |
| Busca offline/online do código                               | 256 bits, digest sem texto claro; cinco tentativas e quotas; não há OTP curto                         |
| Acesso entre empresas, contas ou sessões                     | Vínculo completo e autorização atual; futuro adapter não pode confiar só em GUC                       |
| Emissor rebaixado/removido, convite revogado, sessão apagada | Reconsulta de estado e recusa; propagação física de invalidação depende da 0005/adapter               |
| Replay ou duas aceitações                                    | Consumo e membership na mesma transação abstrata; mutex de teste não prova concorrência PostgreSQL    |
| Reenvio concorrente e retorno de entrega fora de ordem       | Substituição transacional, cooldown compartilhado e comparação do ID atual                            |
| Falha de provedor/COMMIT                                     | Pendente nega, UNKNOWN não ativa, sem retry; resultado incerto permanece distinto                     |
| Enumeração/vazamento                                         | Respostas uniformes e diagnósticos de códigos fixos; igualdade de tempo ainda não demonstrada         |
| CSRF, XSS, interceptação, sessão roubada                     | Sem endpoint novo; HTTPS/CSRF/origin/CSP e limites HTTP são critérios da integração futura            |
| Credencial routepay_app ou servidor comprometidos            | Fora da garantia de independência no banco; adapter já pode alterar identidades e falsificar contexto |

INVALIDATED físico imediato requer sinais transacionais de logout/unlink/identidade
e convite. O núcleo nega com estado atual mesmo que a linha antiga continue READY.
Não foi implementado listener Better Auth, trigger de invalidação ou limpeza.
Futuro desenho precisa impedir reutilização após invalidação/recriação de contexto
e coordenar o ciclo de versões com todas as operações relevantes.

## Proposta técnica de migration 0005 — não é migration executável

**Não foi criado SQL de desafios/provas.** A `0004` contém somente o bloqueio
legado, sem prova de e-mail. Para a futura `0005`, há decisões pendentes importantes;
SQL parcial poderia ser aplicado pelo executor de migrations como se estivesse
pronto. Os nomes abaixo são propostas, não tabelas/funções existentes.

### Modelo candidato

`organization_invitation_email_challenges`:

| Campo                           | Tipo PostgreSQL proposto / regra                                          |
| ------------------------------- | ------------------------------------------------------------------------- |
| id                              | uuid PK                                                                   |
| organization_id, invitation_id  | uuid NOT NULL; FK composta para convite/organização correspondentes       |
| user_id, session_id, account_id | uuid NOT NULL; FKs para auth_users/auth_sessions/auth_accounts            |
| google_sub, identity_version    | text NOT NULL; identidade imutável esperada, validada contra estado atual |
| recipient_email, purpose        | text NOT NULL; e-mail canônico, finalidade única permitida                |
| code_digest, digest_version     | text NOT NULL; SHA-256 hexadecimal, versão 1                              |
| status                          | text NOT NULL; seis estados fechados descritos acima                      |
| attempts                        | smallint NOT NULL, CHECK entre 0 e 5                                      |
| created_at, expires_at          | timestamptz NOT NULL; 0 < prazo <= 5 minutos                              |
| consumed_at, invalidated_at     | timestamptz; CHECKs de correspondência ao estado                          |

Índices candidatos: FKs, expires_at para retenção e unicidade parcial por
usuário/convite/finalidade nos estados ativos DELIVERY_PENDING/READY. Não indexar
com `now()` ou depender só da unicidade para autorização. Contexto composto deve
garantir que sessão/conta pertencem ao usuário e convite à organização; FKs
simples não demonstram isso. `0001` não possui todos esses UNIQUE compostos:
avaliar índices adicionais na própria 0005 ou validação em funções/triggers sob
locks. Política ON DELETE/CASCADE versus RESTRICT deve permitir logout e unlink
sem bloquear a autenticação e sem conservar provas utilizáveis; ainda pendente.

Tabela separada de buckets persistentes: chave opaca PK, início da janela,
última reserva e contador; CHECKs de contador e tempo, retenção limitada. Ordenar
aquisição de locks das chaves para não criar deadlocks entre várias quotas.
Não guardar código em texto claro em tabela/outbox. Esta proposta invalida
pendências e exige nova emissão após crash; outbox com segredo recuperável exigiria
outro desenho de criptografia/retentativa, ainda não aprovado.

### Fechamento do legado e privilégios efetivos

Inventário estático de `0003`: somente
`public.routepay_accept_invitation(invitation_hash text, actor_email text)` insere
membership na aceitação (linhas 261–282); EXECUTE é concedido a routepay_app
(294–297). Funções create/revoke/list/preview não criam esse vínculo. A `0002`
permite criar organização com seu primeiro OWNER, operação distinta que deve ser
preservada; tabelas empresariais não concedem INSERT direto à aplicação.

A futura 0005 deve preservar o bloqueio preparado na 0004 e, em sua instalação:

1. Revogar EXECUTE da assinatura `public.routepay_accept_invitation(text,text)`
   de PUBLIC e routepay_app. Verificar concessões efetivas/herdadas, não só ACL
   direta; PostgreSQL não possui DENY. Não remover roles do cluster como atalho.
2. Substituir o corpo legado por recusa fixa, sem mutação, preservando assinatura
   até revisar dependências. Isso evita delegação acidental por wrappers existentes.
3. Criar nova entrada de aceitação que exija sessão atual e código/derivado
   vinculado, confira e consuma desafio e convite juntos. Não delegar à função
   antiga. Novas funções internas não terão EXECUTE para PUBLIC/routepay_app;
   SECURITY DEFINER, se necessário, terá search_path restrito e referências
   qualificadas, privilégios mínimos e proprietário migrator.
4. Negar CRUD direto nas tabelas de desafios/buckets e manter a negação em
   convites/memberships. Habilitar RLS e políticas revisadas; uma tabela com RLS
   sozinha não prova que funções expostas são seguras.
5. Verificar catálogo por todas as assinaturas, dependências e funções SECURITY
   DEFINER acessíveis, para descartar overload/wrapper legado, grants herdados
   ou retorno de permissão via PUBLIC. Testar chamada SQL direta sem prova.

As decisões de ACL usam como referência o
[REVOKE do PostgreSQL 18](https://www.postgresql.org/docs/18/sql-revoke.html).
Em 21/12/2026, ação e caso de uso já recusam aceite incondicionalmente. A `0003`
permanece imutável; o bloqueio SQL depende da aplicação autorizada da `0004`, realizada
somente no cluster descartável. A proposta de `0005` não pode delegar aceite à função legada.

### Transações, locks e incompatibilidades a resolver

Preservar organização → convite das funções existentes. Ordem candidata para
novo fluxo: sessão → conta/identidade → organização → convite → buckets ordenados
→ desafio → membership. Definir uma única ordem global compatível com
logout, unlink, administração e FKs antes de implementar. Não misturar as ordens
nas rotinas de emissão/ativação/validação. READ COMMITTED por si só não serializa
todas as invariantes; exigir locks e revalidação após espera.
[Isolamento PostgreSQL 18](https://www.postgresql.org/docs/18/transaction-iso.html).

Dois bloqueios concretos de integração com o código atual:

- `getSessionState()` projeta apenas usuário, descartando ID/expiração da sessão.
  Criar leitor interno específico sob revisão, sem expor cookie/token ou confiar
  no navegador; não modificar Better Auth como atalho.
- `withOrganizationTransaction()` sanitiza erros como UNAVAILABLE sem sinalizar
  COMMIT incerto ao chamador. O adapter futuro precisará preservar essa distinção
  com revisão compatível; não converter todo UNAVAILABLE em rollback confirmado.
  `EmailProofCommitUnknown` é contrato novo, não comportamento já implementado no pg.

Não usar histórico persistido ou custom GUC como prova autônoma. Mesmo com sessão
referenciada, quem controlar servidor/credencial routepay_app pode forjar registros
ou entrega: o PostgreSQL não verifica se um e-mail realmente saiu.

## Testes e próximos passos

Os testes usam identidades `example.invalid`, relógio controlado, provedor falso
e snapshot transacional sob mutex JS. Cobrem códigos independentes, prazos,
tentativas, quotas, reenvio, replay, bindings, autorização, envio incerto,
respostas sanitizadas, concorrência simulada e ambos os resultados de COMMIT
incerto. Rollback é um descarte de snapshot; não é uma conexão interrompida real.

Nenhum mock demonstra RLS, triggers, FKs, ACLs, locks, isolamento ou atomicidade do
PostgreSQL, nem entrega, reputação, limites ou privacidade de provedor real.
Também não foi criada suíte HTTP ou garantia de tempo de resposta constante.

O registro original de 15/11/2026 mencionava 755 testes unitários, formatação,
lint, typecheck e build aprovados. Não há log datado versionado dessa execução;
essa contagem não se baseia a validação atual. Os comandos e resultados observados
em 21/12/2026 constam no [registro de evidências](../testing/invitation-acceptance-lockdown.md).
Na etapa offline, os cenários PostgreSQL históricos não foram reexecutados. A validação
final posterior executou novamente as suítes em cluster descartável e validou 0004,
conforme o relatório final citado no início desta página.

Próximas etapas, dependentes de revisão/autorização específica:

1. Revisar política de destinatários, token longo, limites, retenção e tratamento
   de resultados incertos; confirmar simplicidade/usabilidade da futura interface.
2. Resolver contexto de sessão/versão da identidade, transações, ordem de locks,
   FKs/invalidação e persistência distribuída dos buckets; só então escrever 0005.
3. Auditar nova migration/adapter e provar bloqueio do legado, falhas, concorrência
   e rollback no PostgreSQL isolado autorizado, preservando a política de destinos.
4. Avaliar fornecedor sem despesas obrigatórias, sem configurar/enviar agora.
   Exigir prazos, idempotência quando documentada, supressão de logs sensíveis,
   retenção, domínio de envio e tratamento de falhas. Não inventar garantias.
5. Projetar HTTP com CSRF, origem, cache, HTTPS e resposta uniforme; revisar
   serialização e abuso antes de qualquer liberação de convites reais.
