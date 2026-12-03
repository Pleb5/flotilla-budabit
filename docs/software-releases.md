# Software releases (NIP-82)

Repositories have a host-native **Releases** tab for browsing and downloading NIP-82 software:

- Tab: `/git/<repository naddr>/releases`. It is stable across versions and visible to everyone.
- Release page: `/git/<repository naddr>/releases/<release naddr>`, the existing shared-link route.
- The production app is `https://budabit.club`. `budabit.org` is the landing site and has no
  `/git` routes.
- Publishing stays in the Releases extension (`/git/<repository naddr>/extensions/releases`).
  For maintainers who enabled it, the tab links there with **Publish release**. Its separate
  repo tab is hidden so the repository has one Releases tab.

Code: `src/app/core/software-releases.ts` (discovery and validity),
`src/app/core/software-release-link.ts` (shared release links),
`src/routes/git/[id=naddr]/releases/`.

## Reference implementations

NIP-82 drafts differ, so BudaBit follows the reference implementations rather than a draft:

- GitWorkshop `51cee80676f1a506ff1ac9bf4bc34dacd669e6be`: `src/casts/Software.ts`,
  `src/hooks/useSoftwareReleases.ts`, `src/pages/repo/RepoReleasesPage.tsx`,
  `src/pages/repo/RepoLayout.tsx`.
- ngit `da36896c0eb267cabe292d76a76cf05e179210ab`: `docs/release-api.md` (Trust and
  publication authority; Discovery and validation; Release consistency), `docs/self-update.md`.

Both commits matched their maintainer-signed kind 30618 state on `wss://relay.ngit.dev` on
2026-12-03. Re-read them when they move.

## Rules

These rules apply to the tab and to release pages except where noted under
[Differences](#differences-from-the-references).

- **Repository coordinates:** `30617:<maintainer>:<d>` for the announcement's owner and each
  maintainer it declares.
- **Application (32267):** has `d` and `name`; its author is a maintainer; and an `a` tag names a
  current repository coordinate. A matching `repository` URL alone does not link it.
- **Release (30063):**
  - signed by the application's author;
  - has `i`, `version`, `d` = `<i>@<version>`, a non-empty `c` and at least one hex `e`;
  - an application `a` is optional (Zapstore omits it), but must name the same identifier.
    Without one, the release belongs to its author's application `i`.
- **Asset (3063):**
  - read only by the exact `e` IDs of a trusted release, and signed by the release author;
  - valid `i`, `m`, hex `x` and `version`;
  - an optional application `a` must name the release's application;
  - a `url`, if present, must be HTTPS.
- **Revisions:** the newest revision of each address wins (`created_at`, then the lowest ID). An
  invalid newest revision is omitted; an older revision never replaces it.
- **Channels:** the newest `main` release of each application is **Latest**. Newer releases on
  other channels appear beside it with their channel name. Older versions are folded and link
  to their release pages.
- **Downloads:** only the URL the signed asset declares. No Blossom server is guessed from the
  hash. A release `commit` is shown when it is a full Git object ID.
- **Deletions:** kind 5 by coordinate for applications and releases, and by ID for assets.

## Discovery

- **Relays:** the announcement's `relays` plus the `r` relays of the selected community's loaded
  definition (at most 10).
- **Filters:**
  - applications: `{kinds: [32267], authors: maintainers}`. This is a superset of the
    references' `#a` filter, so a newer revision that drops the link revokes it.
  - releases: `{kinds: [30063], authors: application authors, "#i": application identifiers}`.
  - assets: `{kinds: [3063], ids}` on the same relays plus the release's `e` relay hints.
- **Per-relay reads:** each relay is read separately. A relay that fails, times out or returns a
  full page of 500 events counts as incomplete, and the tab says so.
- **Link relay hints:** release links carry up to three relays that returned the release. Shared
  links therefore resolve for viewers with another community, or none, selected.

## Loading states

The repository announcement establishes authority, so neither page answers before it is loaded:

1. While the announcement or repository cache loads, the page shows **Loading repository…**.
2. If the release is not found while a relay did not complete, or while the selected community's
   definition is still loading, the page says so and offers a refresh.
3. **This release is unavailable under the current repository and application authority**
   appears only after a lookup that every relay completed.

## Differences from the references

1. **Relays:**
   - GitWorkshop reads applications from repository relays only. It reads releases from those
     relays plus each publisher's NIP-65 outboxes and `wss://relay.zapstore.dev`.
   - ngit reads from repository relays.
   - BudaBit adds the selected community's relays, where BudaBit releases are published. It adds
     no Zapstore relay or publisher outbox by default.
   - So Freedom Builders' mobile app and older desktop releases, which are only on
     `relay.budabit.club`, appear here but not on GitWorkshop.
2. **Maintainers:** GitWorkshop and ngit use the directional, confirmed maintainer graph. BudaBit
   uses the owner and the maintainers declared by the selected announcement, as elsewhere in
   `/git`.
3. **Asset identity:** ngit treats asset `i` and `version` as independent of the release.
   BudaBit still requires them to match on both pages, as release pages always have. A
   non-matching asset is reported as unavailable or failed validation. Assets with a non-HTTPS
   `url` are also rejected; GitWorkshop accepts `http`.
4. **Legacy releases on release pages:** a shared link to a release without `c` still resolves
   and is treated as `main`. The release page also accepts a missing `i` or `version` derived
   from `d`, as it always has. The tab omits these releases, as both references do.
5. **Invalid revisions:** ngit reports an invalid newest revision as invalid. BudaBit and
   GitWorkshop omit it.
6. **Interface:**
   - the tab is grouped by application, with downloads for the latest release on each channel;
     GitWorkshop shows a timeline instead;
   - the tab is always shown; GitWorkshop shows it when releases exist or to maintainers;
   - there are no magnet links;
   - a release `commit` is shown but not checked against Git tags.
7. **Bounds:** one page of up to 500 events per relay and read; GitWorkshop requests 30 releases
   per application.

Changing difference 3 or 4 changes the shared release-link behavior that
`src/app/core/software-release-link.test.ts` describes; decide that separately.
