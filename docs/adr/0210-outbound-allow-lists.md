# 0210. Private networks a self-hosted server may reach: allow-lists

- Status: Accepted
- Date: 2026-11-20
- Extends: ADR 0019 (`outboundFetch` and the private switch), ADR 0144 (`publicHttpsFetch`), ADR 0146
  (`MODEL_ENDPOINTS_PRIVATE`, `allowsPrivateEndpoints`)
- Code: `packages/engine/src/net-guard.ts` (`allowOutbound`, `refusedAddress`, `alwaysBlocked`,
  `internalNameRefused`; `assertPublicHttpsUrl`, `publicHostAddress`, `publicHttpsFetch`; `outboundViaProxy`,
  addendum of 2026-11-30), `packages/engine/src/mail/
  accounts.ts` (custom mail hosts through `publicHostAddress`), `packages/config/src/schema.ts`
  (`OUTBOUND_ALLOW_HOSTS`, `OUTBOUND_ALLOW_CIDRS`), `apps/server/src/start.ts` (set at boot, cleared at shutdown),
  `apps/server/src/app.ts` (a refusal logged), `packages/client/src/lib/errors.ts` (`url.internal` →
  `errors.said.privateNetwork`)

## Context

Addresses a workspace types (a custom MCP server and its sign-in, its own bucket, a database, a mail server, a
password manager) are guarded against SSRF: private, loopback, link-local, metadata, CGNAT and reserved addresses
are refused. A self-hosted server lets workspaces reach its own network with the private switch
(`allowsPrivateEndpoints`: self-hosted and closed to sign-up, or `MODEL_ENDPOINTS_PRIVATE=true`). Its documentation
said it covered custom MCP servers, but only the fetch followed it (`outboundFetch` is the plain `fetch` then): the
check made when the address is typed (`assertPublicHttpsUrl`) still refused every private address, so a server on a
Tailscale tailnet (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) or a LAN couldn't be added, with no setting to allow
it. A server open to sign-up had no way to allow one network without opening all of them. The apps said only
"Check the address", and the server logged nothing.

## Decision

1. **The private switch doesn't open typed addresses.** `assertPublicHttpsUrl`, `publicHttpsFetch` and
   `publicHostAddress` refuse private addresses whatever the switch says: it is on by default on a self-hosted
   server closed to sign-up, and the check also guards the pages agents read, on an address a model chose. A
   self-hoster opts in by naming the networks instead (2).
2. **Allow-lists.** `OUTBOUND_ALLOW_HOSTS` (names, or `*.` and a suffix of two
   labels or more) and `OUTBOUND_ALLOW_CIDRS` (ranges or addresses), set by the operator, let a private address
   through every typed-address guard: `assertPublicHttpsUrl`, `publicHttpsFetch` (checked and pinned at every
   connection as before) and `publicHostAddress` (also the mail server's check at every IMAP connection, in
   `start.ts`). A host on the list may resolve to any private address; a range lets
   its addresses through whatever the name. Unset, nothing changes. agentes.chat Cloud ignores both, with a warning
   at boot.
3. **Checked at connect time.** With either list set, `outboundFetch` is always the pinned `publicHttpsFetch`,
   also with the private switch on (where it is otherwise the plain `fetch`): a name that passed the check and then
   resolves to a metadata or an unlisted address (DNS rebinding) is refused when it connects.
4. **Some addresses never pass.** Loopback and unspecified addresses, link-local ones (the cloud metadata address
   `169.254.169.254` among them), AWS's `fd00:ec2::254` and Alibaba's `100.100.100.200` (inside Tailscale's
   range), multicast and reserved addresses, and the names `localhost`
   and `*.localhost` stay refused even inside an allowed range or behind an allowed name, also with the switch on.
   An IPv4 address carried in IPv6 is judged as the IPv4 address.
5. **Addresses named by someone outside stay public.** An OAuth client's metadata document (`fetchPublicDocument`),
   named by whoever registers a client, follows neither the switch nor the lists. Nor does the question whether
   the internet reaches this server's own address (`publicHostAddress` with `internet`: pictures in emails,
   apps that call from their own servers): a server on its tailnet stays private to those.
6. **The refusal says why.** `url.internal` carries the host. The server logs it as a warning with the route and the
   two settings, and the apps say the address is on a private network: use a public one, or on a self-hosted server allow it with
   `OUTBOUND_ALLOW_CIDRS`.

## Consequences

- A self-hosted server connects an MCP server on its tailnet with `OUTBOUND_ALLOW_CIDRS=100.64.0.0/10,fd7a:115c:a1e0::/48`
  (or `OUTBOUND_ALLOW_HOSTS=*.<tailnet>.ts.net`), whatever the switch and sign-up say.
- A host suffix trusts DNS for every name under it: anyone who can make a name there can point it at the server's
  network. The setting's description says to name a narrow suffix.
- `assertPublicHttpsUrl` also guards the pages agents read and the skills they fetch, so what the lists allow, an
  agent may open too. The lists are the operator's to keep narrow.
- The switch's plain `fetch` stays where no list is set, so a self-hosted server that reached public addresses
  through a proxy the plain `fetch` honours keeps doing so.

## Addendum (2026-12-01): custom MCP servers over http:// and on loopback (#288, #872)

A self-hosted install often runs its MCP servers as plain HTTP on the LAN, a tailnet or the same machine, with no
TLS. Those were refused twice: http:// everywhere, loopback always.

1. **Only a custom MCP server's addresses, only where listed.** The connect check (`connectors/custom.ts`,
   `own-client.ts`), its OAuth discovery, registration and token calls (`oauth-mcp.ts`, `connections.ts`
   `namedTokenFetch`) and the MCP transport (`mcp.ts` `connectOverHttp`) pass `{ localMcp: true }`
   (`OutboundReach`) to `assertPublicHttpsUrl`, `publicHttpsFetch` and `outboundFetch`. With it, an `http://`
   address passes when every address it resolves to is private and allowed by the lists (§2), and the request goes
   over `node:http` to the same pinned address. Every other caller (pages agents read, skills, webhooks, a
   workspace's bucket, a database, a mail server) keeps https:// only and no loopback.
2. **http:// never reaches a public address.** A key or a token sent there would cross the internet in clear text.
   The refusal is `url.http_not_listed`, with the host; the apps say to use https:// or to list the host.
3. **Loopback only when written down as such.** Under `localMcp`, a loopback address passes when the operator put
   it in `OUTBOUND_ALLOW_CIDRS` itself, alone (`127.0.0.1`, `::1`, or with `/32` or `/128`; a range such as
   `0.0.0.0/0` or `127.0.0.0/8` never opens loopback), or the name typed is `localhost` and
   `OUTBOUND_ALLOW_HOSTS` holds `localhost` (the one single-label entry the setting takes). A listed suffix or name
   whose DNS answers loopback doesn't count: its DNS isn't the operator saying "this machine". `*.localhost`,
   unspecified, link-local and metadata addresses stay refused (§4).
4. **No new setting.** The lists stay the opt-in, so agentes.chat Cloud, which never sets them, is unchanged. The
   apps' forms take `http://` for a server by address (`isServerUrl`) and leave the refusal to the server, which
   knows its lists.

Consequences: listing loopback opens every port on the server's machine to everyone who can add a custom MCP
server, so the docs say to do it only with sign-up closed. In a container, `localhost` is the container itself, so a server on the host is reached at its LAN or
`host.docker.internal` address, listed. A program that speaks MCP over stdio on a paired computer is out of reach
here: the server never runs programs there.

## Addendum (2026-11-30): a server whose only way out is an egress proxy

Some self-hosted servers have no route to the internet and no DNS of their own: the app's container sits on an
internal network and leaves only through a forward proxy (`HTTPS_PROXY`) that allows a list of domains. Bun's `fetch`
honours that proxy, so model calls work there, but a typed address didn't: `assertPublicHttpsUrl` resolves the name
here and refused it as `url.not_found`, and `publicHttpsFetch` connects with `node:https` to the address it pinned,
which ignores the proxy and has no route. A custom MCP server, its sign-in, a server icon, a workspace's own bucket and
the pages agents read could not be reached at all.

- **Opt-in, off by default.** `OUTBOUND_VIA_PROXY=true`, with `HTTPS_PROXY` an `http://` or `https://` proxy (the
  config refuses the switch without a proxy it can use; `HTTPS_PROXY` is declared in the schema now, as Bun already read it, and is
  redacted, as it may carry a user and password). Set at boot by `outboundViaProxy`, cleared at shutdown, ignored on
  agentes.chat Cloud with a warning, as the allow-lists are.
- **What still holds.** The scheme, credentials and internal-name checks are unchanged, so are IP literals:
  loopback, link-local, metadata, private and reserved ones are refused before anything is sent. A name that resolves
  here is checked as before: any private address among its answers refuses it (`url.internal`, `OutboundAddressError`),
  unless the allow-lists let it through.
- **What changes.** A name that doesn't resolve here is no longer `url.not_found`: `assertPublicHttpsUrl` lets it
  pass, and the proxy resolves it. `publicHttpsFetch` sends a public address, or a name not resolved here, through the
  proxy by name: a CONNECT tunnel to `host:443` (Bun's `fetch` with its `proxy` option), so a domain allow-list on the
  proxy sees the domain. Redirects are still never followed (a 3xx is a `TypeError`, or comes back as itself with
  `redirect: "manual"`), and a proxy that refuses the tunnel is a network failure (`TypeError`), not a refused address.
- **Allowed private addresses stay direct.** A name that resolves here to a private address the allow-lists let
  through (`OUTBOUND_ALLOW_HOSTS`, `OUTBOUND_ALLOW_CIDRS`) is connected to as before, pinned, never through the proxy:
  the server's own network doesn't depend on the proxy reaching it.
- **The proxy is the fence.** Through the proxy, the address is resolved by the proxy, not here, so neither the
  private-address check nor the pinning against DNS rebinding can apply to it. What a typed address reaches is then
  what the proxy allows: a proxy that allows everything would let a workspace, or an agent reading a page, reach
  anything the proxy reaches, its internal network included. The setting's description and `SELF_HOSTING.md` say so;
  the opt-in exists so that setting `HTTPS_PROXY` alone never moves that fence.
- **Out of scope.** A computer's proxy for agents (ADR 0262) is dialed by its runner, not through this proxy, so its
  host must still resolve here (`assertPublicHttpsUrl` with `direct`). An OAuth client's metadata document
  (`fetchPublicDocument`) stays public-only and direct (5). Direct TCP connections (a database, a mail server:
  `publicHostAddress`) don't go through an HTTP proxy. Where the plain `fetch` is used (the private switch with no
  list set), Bun's own `HTTPS_PROXY` and `NO_PROXY` handling applies as before.
