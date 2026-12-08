# TBC: imagem dos computadores (agentes-computer) a partir da imagem do servidor tbc6.
#
# Igual ao dockerfile_inline do serviço de computador do compose de produção, mais:
# - Chrome for Testing DENTRO da imagem (/opt/google/chrome-for-testing, chamado por /opt/google/chrome/chrome) (decisão: storage.googleapis.com NÃO é liberado na Squid).
#   O runner procura primeiro o Chrome do computador (`findChrome`, GOOGLE_CHROME_LINUX = /opt/google/chrome/chrome,
#   apps/server/runner/browser.ts e install-script.ts) e só baixa o Chrome for Testing quando não acha nenhum
#   (`fetchChrome`). Fora de /home/bun/.agentes-runner, que é volume e esconderia o que a imagem pusesse ali.
# - agent-browser na pasta compartilhada de root (/opt/agentes-runner/browser/agent-browser-<versão>, `sharedBinary`),
#   para o runner também não baixá-lo do github.com.
# Versões e SHA-256 são os mesmos que o runner fixa em packages/adapters/src/machine-protocol.ts da v0.1.29
# (CHROME_FOR_TESTING_*, AGENT_BROWSER_*): o download só acontece aqui, no build (no PC), nunca no contêiner.
#
# Build (no PC, depois da imagem do servidor):
#   docker build -f tbc/atualizacao-0.1.29/computer.Dockerfile \
#     --build-arg AGENTES_IMAGE=agentes-tbc:0.1.29-tbc6 -t agentes-computer:0.1.29-tbc6 tbc/atualizacao-0.1.29

ARG AGENTES_IMAGE=agentes-tbc:0.1.29-tbc6
FROM ${AGENTES_IMAGE} AS server

FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS fetch
ARG CLAUDE_VERSION=2.1.325
ARG CLAUDE_SHA256=0dc4f4a9a165fc60746d7ae8489712e5fc352f1e7ad4eb22e7141bd0812eb0cf
ARG CHROME_VERSION=158.0.8127.107
ARG CHROME_SHA256=6cd5523dce2a8fe69e1578f36602afcee2ddda3d89ca8030abe25d60929353f7
ARG AGENT_BROWSER_VERSION=0.42.0
ARG AGENT_BROWSER_SHA256=b69e0f5ea76dcb51f8f75da6bcb87c7f4d81f79b5738f1f08bd121b51cb3dc57
WORKDIR /dl
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends unzip && rm -rf /var/lib/apt/lists/*
RUN bun -e "for (const [u, f] of [['https://downloads.claude.ai/claude-code-releases/${CLAUDE_VERSION}/linux-x64/claude', 'claude'], ['https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/linux64/chrome-linux64.zip', 'chrome.zip'], ['https://github.com/vercel-labs/agent-browser/releases/download/v${AGENT_BROWSER_VERSION}/agent-browser-linux-x64', 'agent-browser']]) { const r = await fetch(u); if (!r.ok) throw new Error(u + ' HTTP ' + r.status); await Bun.write(f, r); }" \
 && printf '%s  claude\n%s  chrome.zip\n%s  agent-browser\n' "${CLAUDE_SHA256}" "${CHROME_SHA256}" "${AGENT_BROWSER_SHA256}" | sha256sum -c - \
 && chmod 755 claude agent-browser \
 && unzip -q chrome.zip \
 && sed -E 's/[ (].*//' chrome-linux64/deb.deps | sort -u > chrome-deps.txt

FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d
ARG AGENT_BROWSER_VERSION=0.42.0
COPY --from=fetch /dl/chrome-deps.txt /tmp/chrome-deps.txt
# As bibliotecas que o próprio Chrome for Testing declara (deb.deps), mais fontes.
RUN apt-get update -qq \
 && xargs -a /tmp/chrome-deps.txt apt-get install -y -qq --no-install-recommends \
 && apt-get install -y -qq --no-install-recommends fonts-liberation fonts-noto-color-emoji ca-certificates \
 && rm -rf /var/lib/apt/lists/* /tmp/chrome-deps.txt
COPY --from=fetch /dl/chrome-linux64 /opt/google/chrome-for-testing
COPY --from=fetch /dl/claude /usr/local/bin/claude
COPY --from=fetch /dl/agent-browser /opt/agentes-runner/browser/agent-browser-${AGENT_BROWSER_VERSION}
COPY --from=server /app/apps/web/dist/runner/agentes-runner.mjs /opt/agentes-runner/agentes-runner.mjs
RUN chown -R root:root /opt/google /opt/agentes-runner \
 && chmod -R go-w /opt/google /opt/agentes-runner \
 && install -d -m 755 /opt/google/chrome \
 && printf '#!/bin/sh\n# Contêiner read_only: config e cache do Chrome (o banco do crashpad) vão para o /tmp (tmpfs).\nexport XDG_CONFIG_HOME=/tmp/.config XDG_CACHE_HOME=/tmp/.cache\nexec /opt/google/chrome-for-testing/chrome "$@"\n' > /opt/google/chrome/chrome \
 && chmod 755 /opt/google/chrome/chrome \
 && printf '#!/bin/sh\nexec /usr/local/bin/bun /opt/agentes-runner/agentes-runner.mjs "$@"\n' > /usr/local/bin/agentes-runner \
 && chmod 755 /usr/local/bin/agentes-runner \
 && install -d -o bun -g bun -m 700 /home/bun/.agentes-runner \
 && install -d -o bun -g bun -m 755 /workspace \
 && /opt/google/chrome/chrome --version
# O agent-browser abre o socket do seu daemon em $XDG_RUNTIME_DIR (a home é só leitura).
ENV XDG_RUNTIME_DIR=/tmp
USER bun
WORKDIR /workspace
CMD ["agentes-runner", "start"]
