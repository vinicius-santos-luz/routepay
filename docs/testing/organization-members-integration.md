# Integração PostgreSQL da entrega 0003

## Estado e limites

Baseline histórico `0001`–`0003`, com relatório local anterior de 66 cenários aprovados,
consultado em **21/12/2026**. O arquivo não contém data de execução. A correção offline
não executou PostgreSQL. A validação posterior repetiu 52/66 cenários e 35 verificações
de bloqueio em cluster descartável, sem `routepay_dev`; ver o
[relatório final](final-validation-20261221.md) e
[evidências e limites](invitation-acceptance-lockdown.md). Testes unitários e análises
estáticas não comprovam RLS, constraints ou concorrência no PostgreSQL.

O runner preserva os testes SQL legados de integridade/concorrência e rejeita histórico
contendo `0004` antes de criar fixtures. O cenário da camada de aplicação agora exige
recusa de aceite, mantendo o convite pendente e nenhum vínculo. Não reverter o bloqueio
ou conceder EXECUTE para rodar esse baseline em banco atualizado.

A aceitação é negada na ação e no caso de uso, inclusive para identidades sintéticas.
O bloqueio SQL depende de aplicar a `0004`, validada somente em cluster descartável,
sem aplicação nos clusters permanentes.
Ainda falta evidência recente e verificável da titularidade do e-mail. Esta suíte usa
identidades sintéticas injetadas nos casos de uso e registros fictícios de contas
Google, sem OAuth, tokens do provedor ou alteração no Better Auth. Consulte
[o bloqueio de identidade](../architecture/invitation-identity-freshness.md).

## Destino permitido e pré-requisitos

- PostgreSQL 18 ou superior, cluster `18/routepay_test`, TCP `127.0.0.1:5433`,
  banco `routepay_dev`, proprietário `routepay_migrator`.
- Papéis exclusivos desse cluster: `routepay_app` e `routepay_migrator`, sem
  superusuário, BYPASSRLS, CREATEDB, CREATEROLE ou REPLICATION.
- Node.js e dependências já instaladas, terminal interativo no WSL e migrations
  0001/0002 previamente aplicadas e com checksums corretos no cluster isolado.
- `cluster_name` precisa retornar exatamente `18/routepay_test`. A suíte exige
  que seja uma configuração de contexto `postmaster`, sem reinício pendente. Não
  substitui essa prova por nome do banco, variável de ambiente ou custom GUC.
- Não conceder privilégios adicionais para fazer um teste passar. A simulação de
  perda de conexão usa término de uma conexão do próprio `routepay_app`, cujo PID,
  papel, banco e `application_name` exclusivo são conferidos antes da operação.
  Se o servidor impedir isso, o cenário falha; não conceder `pg_signal_backend`.

Cada checkout valida a identidade real na mesma conexão: endereço, porta, banco,
proprietário, `current_user`, `session_user`, versão numérica, nome do cluster,
codificação UTF8 e atributos dos papéis. Ausência ou divergência interrompe a
execução antes de entregar a conexão a qualquer cenário de escrita. A porta 5432,
hosts remotos e outros bancos não são alternativas aceitas.

A barreira reutiliza `tests/integration/postgres-target.ts`, inclusive no executor
oficial quando solicitado o modo isolado. A política de destinos da aplicação
permanece intacta. Nenhum runner carrega dotenv ou usa `DATABASE_URL` como fallback.
O nome de cluster distingue os dois ambientes que se chamam `routepay_dev`; ele
depende da configuração confiável do servidor local. Isso não protege contra um
administrador do sistema/servidor que controle o ambiente e falsifique sua identidade.

## Fases, credenciais e comandos futuros

Os comandos de conexão abaixo são instruções para uma etapa futura autorizada.
Executá-los apenas no repositório RoutePay. Nunca reutilizar credenciais do
desenvolvimento ou de outro projeto, nem digitá-las em argumentos, arquivos ou chat.

A única verificação deste guia que não conecta nem cria socket é:

```bash
env -i PATH="$PATH" node --experimental-transform-types --conditions=react-server scripts/test-organization-members.mts --self-check
```

O canal de credenciais foi extraído do runner 0002 para
`scripts/integration-cli.mts`. Cada fase inicia um canal Unix de uso único, com
diretório privado 0700 e socket 0600, propriedade do usuário atual e validação de
caminhos. As duas senhas são lidas em prompts ocultos sem histórico e enviadas
somente em memória. Existem limites de tamanho e tempo de espera. Strings do
JavaScript não oferecem garantia de apagamento físico da memória; buffers de
transporte são zerados. O modelo pressupõe um usuário/sistema operacional confiável.

Antes da aplicação da 0003, iniciar no primeiro terminal:

```bash
env -i PATH="$PATH" node --experimental-transform-types --conditions=react-server scripts/test-organization-members.mts --preflight-before --confirm-isolated=18/routepay_test
```

No segundo terminal, fornecer **somente as senhas do cluster isolado**:

```bash
env -i PATH="$PATH" node --experimental-transform-types --conditions=react-server scripts/test-organization-members.mts --provide-credentials
```

Essa pré-verificação é somente de leitura: exige histórico contendo exatamente
0001/0002, seus checksums esperados e ausência de `organization_invitations`.
Os três arquivos SQL locais também precisam corresponder aos checksums fixados
em `member-contract.ts`. Divergência exige investigação, sem atualizar hashes para
contornar a barreira.

### Aplicação futura, após autorização específica

Somente o executor oficial aplica migrations. No alvo 5433, ele exige
`--isolated-test=18/routepay_test`, além de `--confirm-local=routepay_dev`, e repete a
verificação real de identidade **na mesma conexão** usada para aplicar o SQL.
Não basta o sucesso de uma pré-verificação em outro processo.

Após aprovação específica e pré-verificação bem-sucedida, este exemplo permite
injetar a senha oculta somente no processo filho do executor, sem gravar arquivos
ou incluir a senha/URL no histórico do shell. O comando não deve ser executado
nesta etapa de preparação:

```bash
env -i PATH="$PATH" node --experimental-transform-types --input-type=module -e '
import { readTestPassword } from "./scripts/integration-cli.mts";
import { spawn } from "node:child_process";
try {
  const password = await readTestPassword("routepay_migrator");
  const target = new URL("postgresql://routepay_migrator@127.0.0.1:5433/routepay_dev");
  target.password = encodeURIComponent(password);
  const child = spawn(process.execPath, [
    "scripts/database.mts", "migrate", "--confirm-local=routepay_dev",
    "--isolated-test=18/routepay_test"
  ], {
    stdio: "inherit",
    env: { PATH: process.env.PATH, MIGRATION_DATABASE_URL: target.href }
  });
  child.once("error", () => {
    console.error("Não foi possível iniciar o executor isolado.");
    process.exitCode = 1;
  });
  child.once("exit", code => { process.exitCode = code ?? 1; });
} catch {
  console.error("Configuração isolada interrompida; nenhum detalhe foi registrado.");
  process.exitCode = 1;
}
'
```

A variável é exclusiva de migrations; nenhuma credencial de aplicação é fornecida
a esse processo. O ambiente de um processo pode ser acessível a processos do mesmo
usuário e administradores locais: não usar em sistema compartilhado não confiável.
O executor mantém locks, histórico, checksums e transações existentes. Não executar
o SQL manualmente, mudar grants, remover triggers ou flexibilizar a política.

O ciclo observado da conexão fica em `scripts/migration-connection.mts`. O listener
de erro é instalado antes de `connect` e mantido até o encerramento. Após perda de
conexão, nenhuma nova consulta é enviada. Falhas antes de COMMIT, resultado
potencialmente incerto durante COMMIT e COMMIT confirmado com falha posterior são
distinguidos por mensagens fixas. Não existe repetição automática, nem promessa de
rollback confirmado quando a conexão foi perdida.

Depois, repetir o canal de credenciais usando esta fase no primeiro terminal:

```bash
env -i PATH="$PATH" node --experimental-transform-types --conditions=react-server scripts/test-organization-members.mts --preflight-after --confirm-isolated=18/routepay_test
```

Ela exige exatamente as três migrations e confere a estrutura e os privilégios.
O checksum esperado da 0003 é
`4d70a5964df1515c14296846bf37b50fd5fd09472376c73c09c5094a8569cfe1`.

Somente após essa conferência, executar a suíte completa, novamente fornecendo as
credenciais no segundo terminal:

```bash
env -i PATH="$PATH" node --experimental-transform-types --conditions=react-server scripts/test-organization-members.mts --listen --confirm-isolated=18/routepay_test
```

Nenhuma dessas fases do runner de integração aplica migrations. O runner anterior
`test-organizations.mts` continua exigindo o histórico 0001/0002; não deve ser usado
após a 0003, pois rejeitará o histórico adicional. Seu canal foi compartilhado,
sem relaxar suas garantias ou alterar a suíte original.

## Cenários e evidências previstas

São 66 cenários preparados na fase completa; as fases anteriores contêm dois
cenários (`before`) e três (`after`). Esses números descrevem o código da suíte,
não resultados de execução PostgreSQL.

| Grupo                | Verificações reais preparadas                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Estrutura            | Oito tabelas, proprietários, três tabelas com RLS, política restritiva de convites, oito índices e 24 constraints de convites (7 CHECK, 5 FK, 9 NOT NULL, 1 PK e 2 UNIQUE), FKs RESTRICT, onze funções com proprietário/search_path/SECURITY DEFINER/EXECUTE esperados, PUBLIC sem EXECUTE, ausência de privilégios DML/DDL/histórico para app. |
| Isolamento           | OWNER/ADMIN/OPERATOR Alfa, OWNER Beta, sem vínculo, removido, suspenso, sem Google, não verificado, organização inativa, UUID inexistente/malformado, e-mail divergente e contexto ausente/malformado/inexistente; leituras RLS entre organizações e funções autorizadas.                                                                       |
| Limite do GUC        | Demonstração controlada de que a credencial app consegue falsificar contexto e operar como outra fixture. O GUC não é identidade autenticada; validação server-side permanece obrigatória.                                                                                                                                                      |
| Convites             | Matriz de nove combinações emissor/papel, visibilidade/revogação de ADMIN, IDOR, e-mail/hash/replay/duplicação, estados e FKs, membership existente, emissor removido/suspenso/rebaixado, organização desativada, prazo de 72h e expiração entre preview/aceitação.                                                                             |
| Aplicação            | Casos de uso e repositório reais sobre PostgreSQL, geração de token, persistência SHA-256 e uso único, com identidade sintética injetada.                                                                                                                                                                                                       |
| Concorrência         | Dupla aceitação, aceitação antes de revogação, revogação antes de aceitação e dupla revogação. PIDs distintos, bloqueio observado por `pg_blocking_pids` e estado persistido/membership conferidos depois do COMMIT.                                                                                                                            |
| Falhas e invariantes | Rollback após criação de membership, lock timeout 55P03, deadlock deliberado 40P01 apenas entre duas organizações da execução, proteção concorrente do último OWNER com COMMIT rejeitado e restauração dos papéis temporários.                                                                                                                  |
| Pool e transporte    | Mesmo backend reutilizado após COMMIT/ROLLBACK sem contexto; perda real de conexão própria com rollback observado; COMMIT real seguido de supressão controlada da resposta ao wrapper, sem repetição automática e com resultado persistido conferido por outra conexão.                                                                         |

A negação de SELECT da tabela de convites ocorre primeiro por ACL. Assim, o teste
negativo não prova isoladamente a execução da política RLS dessa tabela; a política
é conferida por catálogo. Não se concede SELECT para contornar esse limite.

O teste de resposta de COMMIT perdida usa injeção de falha no adapter depois de um
COMMIT real. Não prova perda física de pacote TCP entre o servidor e o driver.
Também não há suíte HTTP/OAuth nem comprovação de titularidade atual do e-mail.

Os testes de identidade usam `noGoogle` e `unverified` com ADMIN ACTIVE em Alfa,
comparados ao controle Google/verificado com o mesmo papel. Também tentam aceitar
convites válidos em Beta, onde não possuem membership, com aceitação positiva
equivalente e rollback. Assim, ausência de vínculo não mascara a causa da rejeição.

O rollback da aplicação confere a membership exata antes e depois da falha
controlada. Como a conta app não pode consultar diretamente a tabela de convites,
um cenário complementar de atomicidade usa o migrator para inserir a membership e
atualizar o convite próprios, observar `ACCEPTED` e suas referências dentro da
transação e verificar restauração de `PENDING` após rollback. Esse cenário não
executa a função autenticada de aceitação como migrator e não adiciona privilégios;
os cenários SQL legados exercitam essa função como app. Desde 21/12/2026, o cenário
do caso de uso exige recusa, convite pendente e ausência de novo vínculo.

No teste concorrente do último OWNER, `member-owner-race.ts` cancela a continuação
e bloqueia novas consultas antes de iniciar o encerramento. Somente os sockets dos
clientes reservados pelo cenário são destruídos; as tarefas controladas terminam
antes da liberação dos clientes, sempre descartados. A espera por `end` é limitada
a um segundo e falhas retornam códigos fixos `CLEANUP_FAILED`/`CLEANUP_TIMEOUT`.
Fechar o socket não comprova rollback: falhas mantêm o cenário reprovado e exigem
inspeção posterior dos resíduos, sem repetir COMMIT ou realizar exclusões.

## Fixtures, resíduos e interrupção

Cada execução reserva um UUID aleatório e deriva UUIDs v8 de SHA-256 com namespace
`routepay-it-0003`, alias e UUID da execução. Antes de INSERT, confere ausência dos
usuários/organizações reservados. Não usa upsert sobre dados preexistentes.
Os e-mails são sintéticos em `example.invalid`; nomes usam `IT0003`/`Fixture 0003`
e UUID da execução. Nenhum dado pessoal real é consultado.

As fixtures de base confirmadas são 16 usuários, 15 contas Google fictícias, três
organizações e nove memberships. Cenários concorrentes, expiração, casos de uso e
transporte precisam confirmar convites/memberships adicionais. O relatório conta
os resíduos efetivamente observados, restritos aos UUIDs da execução. Tokens ficam
somente em memória; apenas hashes sintéticos são persistidos no banco de testes.

Os demais cenários usam ROLLBACK. Alterações temporárias de papel/estado têm
restauração em `finally`, limitada às fixtures próprias. Essa restauração não é
garantida se a conexão ou o processo for perdido. Não há DELETE automático de dados
confirmados, pois as regras 0002/0003 impedem exclusão e reescrita de histórico.
Não desabilitar constraints, triggers ou RLS para limpeza.

`Ctrl-C` interrompe a espera de credenciais ou sinaliza cancelamento da suíte;
conexões próprias são encerradas, sem repetir operações de resultado incerto.
Após cancelamento, cenários restantes ficam pendentes e os resíduos podem não ter
sido inspecionados (`inspected: false`, contagens zero **não significam ausência**).
Uma interrupção forçada pode impedir a gravação do relatório. Se houver dúvida,
preservar o cluster para inspeção posterior autorizada, usando o UUID/aliases e
`fixtureId` para identificar somente essa execução, sem consultar dados pessoais.

Reexecutar usa outro namespace e preserva resíduos anteriores. Restauração completa
requer autorização separada para recriar exclusivamente o cluster/banco de testes
ou restaurar um baseline conhecido; esta entrega não automatiza operações
destrutivas nem cria backups. Nunca restaurar o cluster de desenvolvimento 5432.

## Relatório e interpretação

O arquivo `test-results/member-integration/report-<UUID>.json` é criado com modo
0600 em diretório ignorado pelo Git. A escrita exclusiva evita sobrescrever um
relatório anterior. O contrato é fechado: alvo fixo, versões/papéis verificados,
checksums conhecidos das migrations, IDs fixos de cenários, SQLSTATEs permitidos,
contagens, métricas numéricas/booleanas, resíduos e limites fixos de cobertura.
As falhas de validação estrutural usam códigos fixos `STRUCTURE_*`, incluindo
composição, validação e enforcement das constraints; valores do catálogo não são
incluídos no erro ou no relatório.
Não contém mensagens do driver, e-mails, IDs de usuários, tokens ou hashes de
convites. Os únicos hashes publicados são os dos arquivos de migration.

Falha interrompe novos cenários; os seguintes ficam `PENDENTE`. O relatório só
retorna `APROVADA` quando todos os cenários da fase passam e as conexões encerram
sem perda inesperada. Configuração inválida pode falhar antes de haver relatório.
Os campos `migrationsExecuted: false` e `realInvitationAcceptanceReady: false`
sempre permanecem explícitos. Aprovação da suíte não libera convites reais nem
atesta prontidão para produção.

Os testes offline validam barreiras com mocks, contratos do relatório e comandos
que recusam execução antes de conectar, além de `--self-check`. Não substituem a
execução real futura e autorizada desta suíte.
