-- TBC, atualização v0.1.19 (tbc5) -> v0.1.29 (tbc6): retrato do que as migrações 0378, 0386, 0387, 0398 e 0405 mudam.
-- Rodar ANTES do deploy, no Postgres de produção, só leitura (nenhuma escrita no banco):
--   docker exec -i <postgres> psql -U agentes -d agentes -v dir=/tmp/retrato-tbc6 -f - < retrato-antes.sql
-- (crie antes a pasta: docker exec <postgres> install -d -m 700 /tmp/retrato-tbc6; depois docker cp para /root, 600)
\set ON_ERROR_STOP on
\if :{?dir}
\else
  \echo 'falta -v dir=<pasta onde gravar os CSV>'
  \quit
\endif
BEGIN READ ONLY;

-- 0387: canais que hoje respondem em thread (a migração põe todos em false).
\set f :dir '/antes-tbc6-0387-canais-thread.csv'
COPY (SELECT id, org_id, name, archived_at, deleted_at FROM channels WHERE kind = 'channel' AND reply_in_threads ORDER BY org_id, name) TO STDOUT CSV HEADER \g :f

-- 0378: agentes que pensam num computador e hoje estão SEM "Rodar código" (a migração liga para todos).
\set f :dir '/antes-tbc6-0378-agentes-sem-rodar-codigo.csv'
COPY (SELECT a.id, a.org_id, a.handle, a.name, a.brain FROM agents a WHERE a.deleted_at IS NULL AND a.builtin IS NULL AND a.brain IN ('claude_code','codex','cursor','opencode','grok','antigravity','devin') AND NOT EXISTS (SELECT 1 FROM agent_scopes s WHERE s.agent_id = a.id AND s.connection_id IS NULL AND s.scope = 'sandbox:run') ORDER BY a.org_id, a.handle) TO STDOUT CSV HEADER \g :f

-- 0398: rotinas do assistente (Lodi) que serão desligadas.
\set f :dir '/antes-tbc6-0398-rotinas-lodi.csv'
COPY (SELECT r.id, r.org_id, r.created_by_user_id FROM routines r JOIN agents a ON a.id = r.agent_id AND a.builtin = 'right_hand' WHERE r.active AND r.deleted_at IS NULL AND r.prompt LIKE 'Write this week''s %') TO STDOUT CSV HEADER \g :f

-- 0405: aparência do assistente.
\set f :dir '/antes-tbc6-0405-aparencia-lodi.csv'
COPY (SELECT id, org_id, appearance FROM agents WHERE builtin = 'right_hand') TO STDOUT CSV HEADER \g :f

-- 0386: permissões dos papéis (ganham dm_agents onde há talk_to_agents).
\set f :dir '/antes-tbc6-0386-papeis.csv'
COPY (SELECT id, org_id, kind, name, permissions FROM org_roles ORDER BY org_id, name) TO STDOUT CSV HEADER \g :f

-- Contagens, para conferir depois do deploy.
SELECT
  (SELECT count(*) FROM channels WHERE kind = 'channel' AND reply_in_threads) AS canais_em_thread,
  (SELECT count(*) FROM agents a WHERE a.deleted_at IS NULL AND a.builtin IS NULL
     AND a.brain IN ('claude_code','codex','cursor','opencode','grok','antigravity','devin')
     AND NOT EXISTS (SELECT 1 FROM agent_scopes s WHERE s.agent_id = a.id AND s.connection_id IS NULL AND s.scope = 'sandbox:run')) AS agentes_sem_rodar_codigo;
COMMIT;
