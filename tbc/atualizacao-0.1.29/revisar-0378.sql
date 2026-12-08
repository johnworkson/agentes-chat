-- TBC, depois do deploy da tbc6 (decisão: "Rodar código" continua como hoje; a lista fica para revisão depois).
-- Só leitura. Mostra os agentes do retrato da 0378 (antes-tbc6-0378-agentes-sem-rodar-codigo.csv) e se hoje têm
-- "Rodar código" (sandbox:run). A 0378 só registra o shell que o CLI do computador já tinha na v0.1.19; a partir da
-- tbc6, desligar "Rodar código" na tela passa a travar o shell de fato.
-- NÃO apagar linhas de sandbox:run sem decidir agente por agente: trava o shell de quem o usa hoje.
--   docker exec -i <postgres> psql -U agentes -d agentes -v csv=/tmp/retrato-tbc6/antes-tbc6-0378-agentes-sem-rodar-codigo.csv -f - < revisar-0378.sql
\set ON_ERROR_STOP on
\if :{?csv}
\else
  \echo 'falta -v csv=<caminho do CSV do retrato, dentro do contêiner do Postgres>'
  \quit
\endif
\set lista `tail -n +2 :csv | cut -d, -f1 | paste -sd, -`
BEGIN READ ONLY;
SELECT a.handle, a.name, a.brain,
  EXISTS (SELECT 1 FROM agent_scopes s WHERE s.agent_id = a.id AND s.connection_id IS NULL AND s.scope = 'sandbox:run')
    AS rodar_codigo_hoje
FROM agents a WHERE a.id = ANY (string_to_array(:'lista', ',')::uuid[])
ORDER BY a.handle;
ROLLBACK;
