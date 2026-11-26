# Tarefa 22 — Handlers autorizados pelo publicador

O Studio e o website exportado executam ligações explícitas entre um botão descoberto e uma capacidade registada na origem do site. A ação pode devolver um cálculo ou escrever num output público gerado. O executor, o diálogo de aprovação humana e os recibos são os mesmos usados para as escritas em Live public fields.

## Fluxo do publicador

1. Importar HTML estático. Em **Review public fields**, aprovar os campos de entrada, o output e os respetivos vocabulários. Incluir nos valores públicos do output os resultados que a escrita pode produzir.
2. Em **Bind publisher actions**, escolher o botão, a implementação registada, as entradas por ordem e, para uma escrita, um único output. O painel apresenta o nome, o schema de argumentos e a classificação de efeito. Selecionar **Authorize binding**.
3. Inspecionar o catálogo, a rede e o manifesto. Executar a ação em **Invoke** ou através do Agent Loop com o router configurado em **LLM settings**. O nome da ferramenta identifica a ação descoberta. O handler identifica o código confiável que implementa a operação.
4. Para revogar, escolher **Unavailable** e **Remove binding**. Remover um campo da revisão revoga as ligações dependentes. Alterar o HTML exige nova revisão. Um ZIP já descarregado contém a revisão que foi exportada.
5. Exportar o ZIP e servir o diretório extraído como site estático, por HTTPS ou em loopback. O standalone carrega os seus módulos locais e tem a sua própria configuração de inferência.

## Contrato, autoridade e limites

O ponto de extensão é `registerPublisherHandlers(register)` em `runtime/publisher-site.mjs`, um módulo estático mantido por quem controla a origem do Studio. Cada função registada declara `name`, `title`, `effect`, `reads`, `schema` e `run`. O código do publicador deve ser uma computação síncrona que receba os valores públicos por ordem e os argumentos validados e devolva um texto público. Código instalado pelo proprietário tem a confiança normal de JavaScript dessa origem. A revisão de HTML só pode escolher identificadores conhecidos.

As implementações fornecidas são `copyPublicOutput`, `calculatePublicOutput` e `calculatePublicResult`. As duas últimas aceitam `sum` e `difference`, com dois operandos decimais de até cinco algarismos inteiros e duas casas decimais. O resultado passa pela política de texto público. Para escrever, tem também de pertencer ao vocabulário do output autorizado. O registo é independente dos nomes e da estrutura das páginas de teste.

A lista `publisher_actions` do manifesto e as ferramentas da rede referenciam a ação. A entrada no catálogo fixa `handler_binding`, as entradas `read_fields`, o eventual destino `write_output`, o schema, o efeito e o requisito de confirmação. O loader verifica as referências. A montagem confere o contrato com o módulo confiável antes de oferecer a ferramenta. O HTML importado fica num iframe opaco. Atributos como `data-handler` não concedem permissões. Um botão descoberto sem ligação devolve `ACTION_UNAVAILABLE`.

Numa escrita, o executor valida os argumentos e obtém um snapshot dos valores atuais das entradas e do output. O pedido de aprovação identifica a ação, a origem, o handler, o estado atual e o valor proposto. A autorização é de uso único. O runtime volta a conferir os campos imediatamente antes da escrita, altera o output gerado e faz a leitura de verificação. Um timeout após início da mutação deixa o recibo em `unknown` e termina o percurso. O visitante pode recusar a proposta sem alterar o output.

O mecanismo aplica-se a botões estáticos elegíveis, incluindo controlos input de tipo button ou submit. A execução atua na projeção **Live public fields**. Submissões de formulários originais, navegação e integrações com sistemas de terceiros estão fora desta capacidade. Os peers externos não recebem acesso ao registo local. Mantêm-se os controlos de destino BYOK, a política de `sly_data` e os orçamentos de execução.

## Traces recolhidos em Chrome

Em cada página o Chrome importou um ficheiro, concedeu as permissões pela interface, executou o Agent Loop, descarregou o ZIP e abriu o conteúdo extraído numa segunda origem HTTP local. O Studio usou respostas de router em JSON e o standalone em SSE. O router era um mock local com credenciais sintéticas. A mutação DOM, a leitura subsequente e os identificadores dos recibos vieram do runtime em Chrome.

| Página | Ação e argumentos | Output antes → proposto → relido | Recibo no Studio | Recibo no ZIP |
|---|---|---|---|---|
| Notice Board | `exec_button_2({})` copia District | `field_9` · Queued → South → South | `2aa53382-665a-4b8b-bd76-338529c618a3` | `4f508e50-2658-4817-a8be-d513d41b3cdd` |
| Counter Desk | `exec_button_3({"operation":"sum"})` soma 4 e 3 | `field_12` · 0 → 7 → 7 | `04d34a17-a06e-4745-aab5-7e3d5402f672` | `0ec40a9f-0951-42d5-b6ab-44c9ff6f190b` |

Os quatro recibos terminaram em `verified_success`. Uma ferramenta separada de leitura no Counter Desk devolveu `7` enquanto o output ainda mostrava `0`. O mesmo cenário verificou que só a aprovação da ferramenta de escrita atualizava o total.

Os ensaios em ambos os ambientes observaram `ACTION_UNAVAILABLE` para o botão sem handler, `INVALID_ARGUMENTS` para argumentos não declarados, `CONSENT_DENIED` após recusa, `FIELD_REVIEW_CHANGED` para uma entrada editada e reposta durante a aprovação, e `DUPLICATE_TOOL_CALL` na repetição. O ensaio verificou também a revogação no Studio, a opacidade do iframe e a ausência do marcador de dados privados nos pedidos e nos ZIPs. O HTML de teste com um script foi bloqueado para execução e exportação, sem invocar o router.

## Verificação e exemplos

- **Node** · 394 testes passaram, 0 falhas, 0 ignorados. Incluem os 370 anteriores e 24 novos sobre permissões, referências entre artefactos, código fornecido como dados, argumentos inválidos, duplicação, aprovação fora de validade, isolamento de peers e timeout após mutação.
- **Chrome** · Passaram os 12 ensaios de regressão e o novo ensaio com as duas páginas. As regressões abrangem preview, cotação e checkout VoltEdge, descoberta e execução de peers, MCP, SSE, orçamentos, standalone, interoperabilidade, leituras e escritas genéricas.
- **Pacotes** · O ensaio comparou manifesto, rede, catálogo, links e bootstrap apresentados no Studio com os do download. Cada ZIP contém 26 ficheiros, incluindo 18 módulos de runtime conferidos com a árvore de trabalho.

| ZIP | SHA-256 |
|---|---|
| [Notice Board](exports/tarefa-22/notice-board.zip) | `154632a30bae33149576f628a36bd2990f6b40414a225adf49eed0a82a1938e6` |
| [Counter Desk](exports/tarefa-22/counter-desk.zip) | `ffc13f9561514abdfc88b1957bb6942d889886c0dd6f23f26be184ae92049a99` |

Para repetir o ensaio específico e a suíte Node:

```sh
node tests/standalone-browser-runner.mjs --publisher-handlers
node --test tests/*.test.mjs
```

## Ficheiros desta tarefa e estado Git

| Área | Ficheiros |
|---|---|
| Registo, contratos e editor de ligações, novos | `runtime/publisher-site.mjs`, `runtime/publisher-handlers.mjs`, `runtime/publisher-review.mjs` |
| Studio, geração e standalone | `index.html`, `runtime/public-field-discovery.mjs`, `runtime/standalone-export.mjs`, `standalone/site.js` |
| Execução e aprovação | `runtime/public-field-view.mjs`, `runtime/declarative-loader.mjs`, `runtime/declarative-executor.mjs`, `runtime/agent-loop.mjs`, `runtime/action-consent.mjs` |
| Testes, novos | `tests/publisher-handlers.test.mjs`, `tests/public-site-fixture.mjs`, `tests/publisher-handlers-browser.mjs`, `tests/fixtures/notice-board.html`, `tests/fixtures/counter-desk.html` |
| Testes adaptados | `tests/public-field-writes.test.mjs`, `tests/standalone-browser-runner.mjs` |
| Documentação e exemplos | `README.md`, `TAREFA-22.md`, `exports/tarefa-22/notice-board.zip`, `exports/tarefa-22/counter-desk.zip` |

Branch `main`, HEAD `d78b365`. Árvore de trabalho com 11 ficheiros rastreados modificados e 85 não rastreados, incluindo as tarefas anteriores. Índice vazio. Nenhum commit, push, deploy ou serviço externo nesta tarefa.
