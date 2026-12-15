# Publishing Budabit as an nsite (NIP-5A)

Budabit's static production build can also be served from Blossom through public
NIP-5A gateways. This is a second hosting channel for the same app, independent of
the shared web host behind `budabit.club`.

## Current site

| Field         | Value                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------- |
| Site address  | `35128:0a8ecba4868c13e1e84cc5cb58c02c1fd0880d9e5a25a5050ee96ad8a166d7c8:club`                  |
| Signer        | BudaBit community key (same namespace as the `call` and `stream` nsites)                       |
| Blob server   | `https://blossom.budabit.club` (manifest `server` tag)                                         |
| Relays        | `wss://relay.budabit.club`, `wss://relay.nsite.lol`, `wss://nos.lol`, `wss://relay.primal.net` |
| Primary URL   | `https://09h14xrgpe560i6z2325fqp4f2i337l13kxrvka7he8wsrqkzsclub.nsite.run/`                    |
| Alternate URL | `https://09h14xrgpe560i6z2325fqp4f2i337l13kxrvka7he8wsrqkzsclub.nwb.tf/`                       |

The label is the 50-character base36 community pubkey followed by the `d` tag.

## What is published

`scripts/nsite-manifest.mjs` turns `build/` into unsigned templates:

- one kind `35128` manifest mapping every path to its SHA-256 blob hash, with the
  NIP-5A aggregate `x` tag, `server`, `title`, `description`, and `source` tags;
- optionally one kind `5128` snapshot of the same paths (`--snapshot`).

Source maps, `.htaccess`, and hidden paths are excluded except
`.well-known/assetlinks.json` (Android App Links, uploaded as `.json` with
`application/json`). The service worker's precache filter still skips all hidden
paths, so its all-or-nothing install continues to succeed.
`/404.html` is mapped to the SPA shell because NIP-5A gateways serve `/404.html`
for unknown paths, which makes first-visit deep links work.

Blossom stores the MIME type sent at upload and gateways forward it. `nak` derives
the type from the file extension, so `.webmanifest` is uploaded through an
identical `.json` staging copy (same hash, `application/json`).

## Release procedure

Build exactly like `scripts/deploy-main.sh` (production URLs, diagnostics off) from
a committed, clean checkout, adding `VITE_APP_UPDATE_MODE=auto` (see "Updates
without a button" below). Then:

```bash
# Previous manifest, so old tabs can still lazy-load their content-hashed chunks.
nak req -k 35128 -a <pubkey> -d club wss://relay.budabit.club | head -1 > previous.json

node scripts/nsite-manifest.mjs --build build --pubkey <pubkey> --d club \
  --out /tmp/budabit-nsite --server https://blossom.budabit.club \
  --title "BudaBit.club" --description "... <commit> ..." \
  --source https://grasp.budabit.club/npub16p8v7varqwjes5hak6q7mz6pygqm4pwc6gve4mrned3xs8tz42gq7kfhdw/flotilla-budabit.git \
  --previous previous.json --snapshot --gateway nsite.run --gateway nwb.tf

# Upload only missing blobs, in one signed nak process.
nak blossom -s https://blossom.budabit.club check $(cat /tmp/budabit-nsite/hashes.txt)
nak-account run --as <alias> -- blossom -s https://blossom.budabit.club upload <missing files...>

# Sign and publish the manifest (and snapshot) in one process.
{ jq -c . /tmp/budabit-nsite/manifest.template.json; jq -c . /tmp/budabit-nsite/snapshot.template.json; } |
  nak-account run --as <alias> -- event <relays...>

# Byte-for-byte gateway check of every path, plus deep links.
node scripts/check-nsite-gateway.mjs signed-manifest.json nsite.run
```

The manifest has a single `source` tag, so it names the primary clone URL on
BudaBit's own GRASP server. GitHub
(https://github.com/Pleb5/flotilla-budabit.git) is the secondary mirror.

Upload `uploads.tsv` column 4 (the staged path), not the build path, for
`.webmanifest`. Verify every blob is present before signing the manifest. Read
the events back from each relay and check their signatures afterwards.

## Updates and atomicity

A NIP-5A v2 manifest is a single signed event, so a release switches every path at
once: there are no independently replaceable per-file events. Blobs are immutable
content hashes. Gateways still cache:

- nsite.run serves cached manifests and refreshes in the background;
- some gateways cache individual responses (for example `max-age=3600`).

An open tab or a stale cached shell can therefore request the previous release's
chunk paths after an update. Keep previous blobs on Blossom and pass `--previous`,
so the new manifest still maps the old `/_app/immutable/*` paths. The service
worker only installs a complete, version-matched cache and serves navigations from
it.

Rollback means publishing a new manifest containing the older path map. Never
delete release blobs while a published manifest, snapshot, or open client may
still need them.

## Updates without a button

nsite builds set `VITE_APP_UPDATE_MODE=auto`. Other builds keep the Reload prompt.

In auto mode, an open page detects and downloads the new build in the background:
`/_app/version.json` is checked every 30 seconds and on focus, visibility, and
reconnect. The downloaded build waits, and the page shows no prompt. The
automatic path itself never replaces a page in use: its startup gate applies the
prepared build only at the next startup (new tab, reload, link open, or browser
restart). This happens before the app renders: no page, widget iframe, wallet,
signer, or session has started in that document yet. Some pages never pass that
gate, and an activation can still reload them and lose unsaved input. These are
pages restored from the back/forward cache, pages the worker does not control,
and tabs of builds from before auto mode (see Limitations). During startup, the
steps run in order: legacy worker cleanup, expected-build check, startup gate,
then update polling. No update check or preparation message runs while the gate
may activate.

The gate checks local conditions first, without messaging or network. It is
skipped unless all of these hold:

- the page is visible and has had no input: pointer, touch, keys, IME
  composition, input, click, focus moving to a page element, paste, drop, or
  context menu. The browser's own focus of the page body after an
  address-bar navigation is not input;
- no reload is already in progress, and this tab has no prepared local
  broadcast (restored from session storage);
- the waiting worker reports a newer build and supports startup activation,
  shown by `startupActivation` in its version reply. Its activation must not
  already have been accepted in this tab; a refused activation does not count.

Only then does the page ask the waiting worker. The worker refuses at once if
another window of the site is open; this needs no network request. Otherwise it
checks that its build is still the published `/_app/version.json` (3-second
timeout). It then rechecks the windows and the page's deadline, and only then
calls `skipWaiting()`. The worker never activates after the deadline, so a reply
the page did not receive cannot lead to a later activation.

Once activation has been accepted it cannot be undone, and activation reloads
every older window. The old worker can delay activation, for example while one
of its requests is still running. In the meantime the accepted worker is still
the registration's waiting worker, and new documents load the old build. These
include a reload of the same tab or a newly opened tab. So the worker first
writes a durable record into its own build cache (`/__budabit_startup_activation_pending__`).
It then rechecks windows and the deadline after that write, removes the record
if either check fails, and only then calls `skipWaiting()`. From just before
its final window count until it decides, the worker already reports a pending
activation, so a document that starts during the decision holds. Every version
reply and every activation reply reports `activationPending`, or
`activationUnknown` when the record cannot be read.

The record has no expiry. It is removed only when that worker activates, when
a worker of the same build installs (rollback or reinstall), or by the refusal
path before acceptance. Reset also deletes it with the caches, but auto mode
never offers Reset. Whenever the worker reports its record outside a running
decision, it calls `skipWaiting()` again, without waiting for it to resolve. The
skip-waiting flag is not guaranteed to survive a browser restart, but the record
is, and held documents ask again every 5 seconds.

Before rendering, every auto-mode document inspects the shared state first,
before any per-tab check such as an attempted build, an expected-build reload,
input, or visibility. It holds while:

- an activation is pending: the waiting worker reports its record;
- an activation is running: a worker other than this page's controller is
  active, or one is activating for an uncontrolled page;
- the state cannot be determined: the registration lookup (3-second bound) or
  the worker handshake does not answer, or the worker cannot read its record.

When none of these applies, one more check runs before the document requests
anything. If its controller already serves another build, the document reloads
into that build before rendering. This happens when the controller switched
before the document could observe `controllerchange`, and this build's lazy
chunks would no longer load. The check never runs while an activation is
pending, so it never messages an old controller that the activation is waiting
on.

A held document shows "Finishing the app update. This tab reloads
automatically." (or "Checking the app update…" when the state is unknown). It
re-inspects every 5 seconds, and nothing can be typed. The activation then
reloads it into the new build, and nothing is lost. A hold ends without
rendering the old build only once nothing is pending, running or unknown. A
replaced worker, a refusal, and an unanswered request that was never accepted
therefore release it. An accepted activation does not: the hold lasts until that
activation happens, however long that takes, and no timeout renders the old
build. After 30 seconds the notice says it is taking longer than usual and
offers "Reload this tab", which reloads only that tab, into the same hold. In
auto mode, Retry and Reset are never offered, because they can force other open
windows to reload.

Otherwise the running build continues. The prepared build waits for a later
qualifying startup, or the browser activates it once no window of the site
remains open.

While precaching a release, any worker (prompt or auto mode) refuses an
`text/html` response for `.js`, `.mjs`, `.css`, `.json`, or `.webmanifest`
paths. Gateways and static hosts can answer a missing file with the app shell
and status 200. The install then fails and is retried, rather than caching HTML
as a script. Fonts and images are not covered.

Limitations:

- A returning visitor's first startup after a release usually runs the previous
  build while the new one downloads; the following startup applies it. First-time
  visitors load the published build directly.
- Builds published before auto mode (including `3599d872c-20261125172754`) keep
  their Reload prompt. Their users move to an auto-mode build after tapping
  Reload, or once every tab of the site has been closed. Tapping Reload
  activates the new worker for the whole site, so every open tab of the site
  reloads, including tabs with unsaved input. The auto-mode build then handles
  later releases.
- Activation still makes every older window of the site reload. The
  single-window check narrows this to windows that open while the activation is
  pending, and those hold unrendered. A page held in the back/forward cache is
  not a window client, so the check cannot see it. If it is restored while an
  accepted activation is still pending, it returns already rendered, without
  passing the startup gate. Its unsaved input, including anything typed after
  the restore, is lost when the activation completes and reloads it. If the
  browser evicts it instead, it simply reloads when revisited.
- A page the worker does not control is still an open window, but it does not
  use the registration. One example is a page opened with a hard reload, which
  bypasses the worker. A newer worker can then activate, for example once every
  controlled tab has closed, or after Reload in another tab in prompt mode. Its
  `clients.claim()` takes control of the page, and its activation broadcast
  reaches it. If the new build differs from the one the page runs, the page
  reloads into it and loses unsaved input. This applies in both modes.
- A waiting worker from a build without startup activation, such as a rollback
  to an older build, is never asked. Nothing is applied automatically.
- While an accepted activation is blocked, every document of the site stays on
  the notice, including newly opened tabs, and the site cannot be used. The
  wait lasts until the old worker's pending events end, and no wall-clock bound
  is guaranteed. Chromium's own limits on that wait run on a monotonic clock,
  which does not advance while an Android device sleeps. Other engines document
  no limit. A hold can therefore last indefinitely. This trades availability for
  never exposing a page that the late reload could wipe.

## Gateway findings (2026-11-25)

| Gateway                               | Result                                                                                                                                                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| nsite.run                             | Works. It adds a CSP without `wasm-unsafe-eval`: `nostr-wasm` falls back to JS, but Pomade/Argon2id (hash-wasm) login cannot run. It serves a stale, pubkey-wide cached `/favicon.ico`. Snapshot labels redirect to its homepage. |
| nwb.tf                                | Works, with no injected CSP. Snapshot labels return 404.                                                                                                                                                                          |
| nsite.lol                             | Broken for this origin. Blossom returns `gzip`/`zstd` with a compressed `Content-Length`. nsite.lol decompresses but forwards that length, which truncates JS, CSS, and HTML. It supports snapshot labels.                        |
| nosto.re, nsite.cloud, shakespeare.to | Not serving these named sites (502, 530, and 404).                                                                                                                                                                                |

Neither working gateway percent-decodes `/fonts/Satoshi%20Symbol.ttf`. The
`Satoshis` font face is currently unused, so this has no visible effect.

## Origin differences

Every gateway is a different browser origin from `budabit.club` and from the other
gateways:

- login state, local storage, IndexedDB, and the service worker are separate on
  each origin, so users sign in again;
- an unreachable origin cannot redirect itself. A returning visitor with an
  installed service worker still gets the cached shell; new visitors need an
  alternate link;
- `corsproxy.budabit.club` allows only Budabit origins, so browser Git-over-proxy
  requests fail on gateway origins;
- `calls.budabit.club` limits `frame-ancestors` to Budabit origins. Embedded calls
  are blocked, but the call widget's new-tab join and the standalone call nsite work;
- `VITE_APP_URL`/`VITE_PLATFORM_URL` stay `https://budabit.club`, so share,
  digest, and alert links point at the canonical domain.
