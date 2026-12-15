# Community Invites and Web Onboarding

This document specifies Budabit's shareable community invite links, signed-out web onboarding flow, inviter attribution on admission applications, moderator direct-add flow, Android App Links verification, and the mobile follow-up contract.

## 1. Overview and Flow

Any current community member, moderator, or owner can generate an invite link for any section of a community. Moderators and owners with grant authority for the selected section can also add a Nostr pubkey directly without requiring an application.

End-to-end invitee journey:

1. **Share**: A member, moderator, or owner opens **Invite** from the community screen or a member/profile screen, chooses a section (default `General`), and copies the link or shares its QR code.
2. **Land (`/i/<naddr>?s=<section>&by=<npub>`)**: Works signed-out with no app install. Displays the community card (name, picture, description, and member count when loaded) plus `Invited by <inviter profile>` when `by` is valid.
3. **Authenticate (signed-out only)**:
   - **Create account**: Enter a display name and optional picture, generate a key pair in the browser via the existing local-key signup utilities (`makeSecret`), complete a **mandatory key backup** (copy or download `nsec` or NIP-49 passphrase-encrypted `ncryptsec`, plus explicit confirmation), and publish the kind `0` profile through the existing `updateProfile` path.
   - **Log in**: Reuse the existing `LogIn` modal (NIP-07 extension, NIP-46 remote signer / Amber / bunker, or local key paste/file with the existing security warning).
   - If the visitor is already signed in, authentication is skipped and they proceed directly to **Join**.
4. **Join**: Loads the selected section's active kind `30168` admission form and submits a kind `1069` admission response through the existing admission workflow. When a valid inviter is present, an optional **"Share who invited me"** checkbox (checked by default) attaches the inviter tag to the kind `1069` event.
5. **Status**: Reuses existing membership and admission state derivation (`Approved`, `Waiting for a moderator`, `Rejected`, or `Banned`) and shows a **Get the app** card linking to Zapstore (`https://zapstore.dev/apps/club.budabit.mobile`).

## 2. Canonical URL Format

```text
https://budabit.club/i/<community naddr>?s=<URL-encoded exact section name>&by=<inviter npub>
```

### Route Choice and Collision Check

- The short route is `/i/[community]` (`src/routes/i/[community]/+page.svelte`).
- Existing top-level routes under `src/routes/` are `[bech32]`, `c`, `chat`, `communities`, `community-guide`, `explore`, `git`, `home`, `people`, `settings`, and `trust-model`.
- `/i/` does not collide with any static route, and `/i/<naddr>` has two path segments (and static prefix precedence over the single-segment `[bech32]` catch-all).

### Query Parameters

| Parameter | Required | Format & Semantics |
| --- | --- | --- |
| `<community naddr>` | Yes | NIP-19 `naddr` for `kind:32222` (`COMMUNITY_DEFINITION_KIND`), containing owner pubkey, 64-hex `d` community ID, and optional relay hints. |
| `s` | Optional (defaults to `General` if present in definition, else first section) | URL-encoded section name matching the community definition's `["content", "<Section>"]` tag **exactly** (case-sensitive; never lowercased because relay policy matches section names case-sensitively). |
| `by` | Optional | Inviter's NIP-19 `npub` (bech32 public key). |

### Example

```text
https://budabit.club/i/naddr1qq9xummnw3ezummjv9kzq...relayhints...?s=General&by=npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsut4l6t
```

Example with a section name containing spaces or mixed case (e.g. `Code-curator` or `Release Team`):

```text
https://budabit.club/i/naddr1...?s=Code-curator&by=npub1...
https://budabit.club/i/naddr1...?s=Release%20Team&by=npub1...
```

### Input Validation Behaviour

- **Invalid `naddr`**: Show a friendly error explaining that the invite link is invalid and cannot be opened.
- **Unknown `s` section**: Still render the community card, show a friendly notice that the requested section was not found in this community, and allow the visitor to pick one of the community's available sections.
- **Invalid `by` npub**: Still render the community card and join flow, show a friendly warning that the inviter parameter is invalid, and omit inviter attribution.

## 3. Security Notes

1. **No bearer tokens — links grant nothing**: Invite URLs contain only public Nostr identifiers (`naddr`, section name, inviter `npub`). Possessing or opening a link confers zero read/write capability and carries no secret, coupon, or pre-signed capability.
2. **Mandatory key backup on web signup**: New accounts generated in the browser cannot proceed past key creation until the user both saves their key (download or copy plain `nsec` or NIP-49 passphrase-encrypted `ncryptsec`) and explicitly confirms that they have stored the backup safely. Changing the encryption mode or passphrase invalidates prior backup completion until saved again.
3. **Optional inviter disclosure**: Kind `1069` admission responses are public Nostr events stored on community relays. Including the inviter is controlled by an explicit opt-in/opt-out checkbox ("Share who invited me", default on) before submission so applicants can apply without publicly linking themselves to the inviter.
4. **Admission requires a moderator/owner signature**: Joining via an invite link only submits a standard kind `1069` application. Access is never granted automatically; a section moderator or the community owner must sign a section profile-list update (`kind:30000`) and review (`kind:7`) to admit the applicant.
5. **"Add directly" enforces section grant authority**: Direct member grants in the Invite dialog are offered only when `getGrantCapability` confirms the signed-in user is the community owner or holds an active moderator profile list for the selected section. Direct grants publish through the same `kind:30000` profile-list (and owner definition-reference update when needed) path as the Moderation page. Optional invite DMs are sent only on explicit user action through the existing NIP-44 kind `14` DM path.

## 4. Relay-Tag Decision for Inviter Attribution on Kind `1069`

When "Share who invited me" is enabled and `by` decodes to a valid 64-hex pubkey, Budabit appends one marked `p` tag to the kind `1069` admission response:

```json
["p", "<inviter-hex-pubkey>", "", "inviter"]
```

### Relay Policy Evidence

Inspected read-only in `/home/johnd/Work/strfry/deploy/budabit/policy/budabit/`:

- `rules.py:543-567`: Routes kind `1069` events carrying a single two-value `h` tag and a marked community `a` tag to `evaluate_branch(..., authority_required=True)`.
- `rules.py:269-278`: Evaluates `kind == P.FORM_RESPONSE_KIND` (1069) solely via `P.is_admission_response(event)` and `if banned: return _banned(community_id)`, then returns `_accept("hosted", community_id)`.
- `protocol.py:1037-1042`: `is_admission_response(event)` checks only `kind == 1069`, `parse_authority(tags) is not None`, and `_single_marked_form(tags) is not None`.
- `protocol.py:703-716` (`parse_authority`) checks only `h` tags and `a` tags with `tag[3] == "community"`.
- `protocol.py:1020-1024` (`_single_marked_form`) checks only `a` tags with `tag[3] == "form"`.
- Unlike kind `7` admission reviews (`protocol.py:1058`, which require exactly one 2-element `p` tag) and kind `30000` moderator requests (`protocol.py:1090`, which forbid `p` tags), kind `1069` places no restriction on `p` tags or additional tags.

### Client Compatibility

- `parseAdmissionResponse` (`src/app/core/community-forms.ts`) validates authority tags and the single marked `form` `a` tag, parses `response` tags, and ignores unrecognized tags; updated clients read `inviterPubkey` strictly from `tag[0] === "p" && tag[3] === "inviter"` with a valid 64-hex pubkey at `tag[1]`.
- Notification filters (`src/app/util/notification-sources.ts`) do not query `#p` on kind `1069`, so adding a marked `p` tag does not generate spurious mention notifications for the inviter.
- Using a 4-element `p` tag with marker `"inviter"` follows Nostr NIP-01 and Communikeys marker conventions (`"community"`, `"form"`, `"response"`), keeps the pubkey relay-indexable, and avoids colliding with any future unmarked `p` tag or form field ID.

## 5. Android App Links and Hosting

- `static/.well-known/assetlinks.json` preserves the existing `social.flotilla` App Links entry and adds `delegate_permission/common.handle_all_urls` for package `club.budabit.mobile` with both the current release signing certificate fingerprint and its v3 rotation ancestor certificate fingerprint.
- `@sveltejs/adapter-static` copies `static/.well-known/assetlinks.json` into `build/.well-known/assetlinks.json`, and `static/.htaccess` serves `.json` with `Content-Type: application/json` and CORS headers for `/.well-known/`.
- `scripts/nsite-manifest.mjs` explicitly allowlists `.well-known/assetlinks.json` so NIP-5A manifests can also include it (uploaded as `.json` with `application/json`) while continuing to exclude `.htaccess` and other dot-paths.

## 6. Mobile Follow-Up Contract (`club.budabit.mobile`)

The Android app (`club.budabit.mobile`) should handle the exact same invite URL format via Android App Links:

### Deep Link Pattern

- Scheme & host: `https://budabit.club`
- Path prefix: `/i/` (full path `/i/<community naddr>`)
- Query parameters:
  - `s`: URL-decoded section name, matched **case-sensitively** against the `kind:32222` definition's `content` section names.
  - `by`: optional NIP-19 `npub` of the inviter.

### Expected Mobile Behaviour

1. **Parse & validate**:
   - Decode `<community naddr>` as a `kind:32222` `naddr` (owner pubkey, 64-hex `d` community ID, optional relay hints). On failure, show a friendly invalid-invite screen.
   - Fetch the community definition (`kind:32222`), profile lists (`kind:30000`), reports (`kind:1984`), and admission forms (`kind:30168`) using relay hints + discovery/outbox fallback.
   - Decode `by` as NIP-19 `npub` (ignore with a non-blocking notice if malformed) and resolve the inviter's profile (`kind:0`) and community role (`owner` / `moderator` / `member`).
   - Match `s` case-sensitively against `definition.sections` (default to `General` if `s` is omitted and `General` exists, otherwise the first section). If `s` is present and unknown, still display the community card with a friendly section-not-found notice and a section picker.
2. **Signed-out handling**:
   - Offer account creation (or Amber/signer login / key import using the same Nostr key format `nsec` / `ncryptsec` created on web) before returning directly to the Join step for the same community, section, and inviter.
3. **Join & Attribution**:
   - If the signed-in user already has access to the target section, show the approved/member state and open the community directly.
   - Otherwise load the section's active `kind:30168` form and render its fields.
   - Show an optional **"Share who invited me"** toggle (default on when `by` is valid). When enabled, append `["p", "<inviter-hex-pubkey>", "", "inviter"]` to the submitted `kind:1069` event.
   - Submit the `kind:1069` event to the community's declared relays and display the live status (`Waiting for a moderator`, `Approved`, or `Rejected`).
4. **Moderator parity**:
   - Display `Invited by <inviter> (<role>)` on application cards when the `["p", <hex>, "", "inviter"]` tag is present on a `kind:1069` response.
   - Provide the matching Invite link + QR share action (generating `https://budabit.club/i/<naddr>?s=<encoded>&by=<npub>`) and moderator **Add directly** flow.
