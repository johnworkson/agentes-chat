-- TBC, depois do deploy da tbc6: devolve "responder em thread" SÓ aos canais do retrato (antes-tbc6-0387-canais-thread.csv,
-- gerado por retrato-antes.sql). Por padrão só mostra o que faria e desfaz (ROLLBACK). Para gravar: -v aplicar=1.
--   docker exec -i <postgres> psql -U agentes -d agentes -v csv=/tmp/retrato-tbc6/antes-tbc6-0387-canais-thread.csv -f - < restaurar-0387.sql
--   ... o mesmo com -v aplicar=1 para gravar.
-- Idempotente: rodar de novo não muda nada. Só toca canais (kind='channel') do retrato que hoje estão em false.
\set ON_ERROR_STOP on
\if :{?csv}
\else
  \echo 'falta -v csv=<caminho do CSV do retrato, dentro do contêiner do Postgres>'
  \quit
\endif
-- Os ids (1ª coluna do CSV, sem o cabeçalho); um id que não seja uuid faz o cast falhar e nada é gravado.
\set lista `tail -n +2 :csv | cut -d, -f1 | paste -sd, -`
BEGIN;
\echo '== Prévia: canais do retrato e o valor de hoje'
SELECT c.id, c.name, c.reply_in_threads AS hoje
FROM channels c WHERE c.id = ANY (string_to_array(:'lista', ',')::uuid[])
ORDER BY c.name;
UPDATE channels SET reply_in_threads = true
WHERE id = ANY (string_to_array(:'lista', ',')::uuid[]) AND kind = 'channel' AND NOT reply_in_threads;
\if :{?aplicar}
COMMIT;
\echo 'GRAVADO'
\else
ROLLBACK;
\echo 'PRÉVIA: nada gravado (use -v aplicar=1)'
\endif
