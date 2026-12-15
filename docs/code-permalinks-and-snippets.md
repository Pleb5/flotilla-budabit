# BudaBit Code Permalinks and Snippets Specification

This document is the canonical reference for BudaBit Web's code/diff permalink URL formats, canonical code snippet / permalink events (`kind: 1623` / `GIT_PERMALINK`), Communikey targeting (`kind: 30222`), and read-only interoperability for NIP-C0 (`kind: 1337`). BudaBit Mobile and other clients MUST match these formats for interoperability.

> **Policy summary:** BudaBit creates and publishes code snippets **exclusively as `kind: 1623` (`GIT_PERMALINK`)**. BudaBit **never** creates, publishes, re-publishes, or edits NIP-C0 (`kind: 1337`) events; any `kind: 1337` events encountered in lists, viewers, feeds, or quotes are rendered **read-only** and labelled `"NIP-C0 (read-only)"`.

---

## 1. URL Permalink Formats

URL permalinks are shareable links to a file/line selection or diff line range. The **"Copy permalink"** action ONLY copies the permalink URL to the clipboard; it creates **no** Nostr event.

### 1.1 File + Line-Range Permalink URL

Canonical route (repo root):

```text
<origin>/git/<repo-naddr>/code?path=<url-encoded-path>[#L<start> | #L<start>-L<end>]
```

Community-prefixed route (when derived from a `/c/<community>/git/...` location):

```text
<origin>/c/<community-naddr>/git/<repo-naddr>/code?path=<url-encoded-path>[#L<start> | #L<start>-L<end>]
```

Rules:
- `<repo-naddr>` is a NIP-19 `naddr` encoding `{ kind: 30617, pubkey: <repo-owner-hex>, identifier: <d-tag>, relays: <relay-hints> }`.
- `path` query parameter is the repo-relative path without leading or trailing slashes, percent-encoded with `encodeURIComponent`.
- Hash fragment (1-based inclusive line numbers):
  - Single line: `#L<start>` (e.g. `#L42`)
  - Multi-line range: `#L<start>-L<end>` where `start < end` (e.g. `#L42-L58`)
  - Parsers MUST accept both `#L42` and `#L42-L42` for a single line, and normalize reversed bounds (`start > end`) by sorting `min..max`.
- Selection updates the URL hash in place via `history.replaceState` without scrolling; clearing the selection (`Esc` or click outside) removes `#L...`.

Examples:
```text
https://budabit.club/git/naddr1qvzqqqrhnypz.../code?path=src%2Fapp%2Futil%2Fcode-snippets.ts#L42
https://budabit.club/git/naddr1qvzqqqrhnypz.../code?path=src%2Fapp%2Futil%2Fcode-snippets.ts#L42-L58
```

### 1.2 Diff Permalink URL

Commit diff:
```text
<origin>/git/<repo-naddr>/commits/<commit-sha>#diff-<sha256(filePath)>[L|R]<start>[-<L|R><end>]
```

Pull request diff:
```text
<origin>/git/<repo-naddr>/prs/<pr-event-id>#diff-<sha256(filePath)>[L|R]<start>[-<L|R><end>]
```

Rules:
- `<sha256(filePath)>` is the lowercase hex SHA-256 of the UTF-8 repo-relative file path (`githubPermalinkDiffId`).
- Side prefix is `R` (new/right side) or `L` (old/left side).
- Single line: `#diff-<hash>R12`; range: `#diff-<hash>R12-R20`.

---

## 2. Canonical Code Snippet / Permalink Event (`kind: 1623`)

BudaBit publishes all code snippets (via **"Create snippet"** from a file/line selection) and diff permalinks as `kind: 1623` (`GIT_PERMALINK`). See `packages/nostr-git-core/src/types/permalink.ts` and `packages/nostr-git-core/src/git/event.ts`.

### 2.1 Content

- **Code snippet**: `content` MUST be the exact selected source lines joined by `\n` (UTF-8 plain source text), or the full file content if created without a line selection.
- **Diff permalink**: `content` is the selected diff lines prefixed with `+`, `-`, or ` `.

### 2.2 Exact Code Snippet Tag Set and Order (`FileView.svelte` + `CreateSnippetModal.svelte`)

Tags are emitted in this exact deterministic order (optional tags omitted when empty/unknown):

| # | Tag | Required? | Description |
|---|-----|-----------|-------------|
| 1 | `["a", "30617:<repo-owner-pubkey>:<repo-id>", "<relay-hint>"]` | When from repo | NIP-34 repository coordinate (`repo.address`); 3rd element omitted if no relay hint (`repo.relays[0]`). |
| 2 | `["repo", "<repo-web-or-clone-url>"]` | When present | First repository web URL (`repo.web[0]`) or clone URL (`repo.clone[0]`). |
| 3 | `["refs/heads/<branch>", "<commit-sha>"]` | When branch & commit known | Branch ref pinned to commit SHA (or `refs/tags/<tag>` for a tag ref). |
| 4 | `["commit", "<commit-sha>"]` | When known | 40-character commit SHA. |
| 5 | `["file", "<repo-relative-path>"]` | Required | Repo-relative file path (e.g. `src/app/util/code-snippets.ts`). |
| 6 | `["lines", "<start>"]` or `["lines", "<start>", "<end>"]` | When lines selected | 1-based inclusive line numbers; 3rd element omitted for a single line (`end === start`). |
| 7 | `["l", "<language>"]` | When detected | Lowercase language identifier (e.g. `typescript`, `svelte`, `rust`, `kotlin`). |
| 8 | `["description", "<description>"]` | Optional | User-provided plain-text description of the snippet (omitted when blank). |

### 2.3 Diff Permalink Tag Order (`DiffViewer.svelte` / `SplitDiff.svelte`)

1. `["a", "30617:<repo-owner-pubkey>:<repo-id>", "<relay-hint>"]`
2. `["repo", "<repo-web-or-clone-url>"]`
3. `["commit", "<commit-sha>"]`
4. `["refs/heads/<branch>", "<commit-sha>"]` (when commit matches a known branch head)
5. `["parent-commit", "<parent-sha>"]` (marks the event as a diff permalink)
6. `["file", "<repo-relative-path>"]`
7. `["lines", "<start>"]` or `["lines", "<start>", "<end>"]`
8. `["l", "<language>"]`

### 2.4 Example `kind: 1623` Code Snippet Event (Personal)

```json
{
  "kind": 1623,
  "created_at": 1765775000,
  "pubkey": "<author-hex-pubkey>",
  "content": "export function buildSelectionHash(start: number | null, end: number | null) {\n  if (!start) return \"\";\n  return `#L${start}`;\n}",
  "tags": [
    ["a", "30617:<repo-owner-hex>:budabit", "wss://relay.damus.io"],
    ["repo", "https://github.com/Pleb5/flotilla-budabit"],
    ["refs/heads/dev", "f6cd1c875d835439d4003111c9247af37cb99503"],
    ["commit", "f6cd1c875d835439d4003111c9247af37cb99503"],
    ["file", "packages/nostr-git-ui/src/lib/components/git/file-view-selection.ts"],
    ["lines", "52", "55"],
    ["l", "typescript"],
    ["description", "Build URL hash fragment for a selected line range"]
  ]
}
```

> Compatibility note: Readers also accept legacy/manual tags `path` or `f` as fallbacks for `file`, and `line` (or `"start-end"` in `lines[1]`) as fallbacks for `lines`.

---

## 3. Community Targeting & Relay Publishing (`kind: 30222`)

All `kind: 1623` snippets and permalinks are published through `publishPermalinkToDestinations` (`src/app/util/permalink-publishing.ts`) using BudaBit's Communikey targeting protocol:

1. **Personal publication** (no `h` tag):
   - Signed by the active user's signer via `publishThunk`.
   - Published to repo-scoped `baseRelays` validated by `requireRepoPublicationScope`.
2. **Community-targeted publication** (for each selected community):
   - A community-scoped copy of the `kind: 1623` event is created with `["h", "<targetingId>"]` prepended to `tags` (where `<targetingId>` is a random ID) and any prior `h` tags stripped.
   - Signed and published to normalized `[...declaredCommunityRelays, ...baseRelays]`.
   - A companion `kind: 30222` (`TARGETED_PUBLICATION_KIND`, `content: ""`) event is signed and published to `[...declaredCommunityRelays, ...baseRelays]` with tags in exact order (`buildTargetedPublication` in `src/app/core/community-protocol.ts`):
     1. `["d", "<targetingId>"]`
     2. `["e", "<published-1623-event-id>", "<relay-hint>", "<author-pubkey>"]`
     3. `["k", "1623"]`
     4. `["h", "<community-id>"]`
     5. `["a", "32222:<community-owner-pubkey>:<community-id>", "<community-relay>"]` (3rd element omitted if no relay hint)
3. **Community permissions**:
   - Communities authorize `kind: 1623` inside the `Code-curator` section (`[{kind: 30617}, {kind: 1623}]`).
   - `kind: 1337` is **not** a community write target, is **not** in `TARGETED_PUBLICATION_KINDS` / `COMMUNITY_TARGETABLE_KINDS`, and has **no** authorization fallback from `1337` to `1623`.

---

## 4. NIP-C0 (`kind: 1337`) Read-Only Policy

BudaBit treats external NIP-C0 (`kind: 1337`) events as **strictly read-only**:

- **No creation:** BudaBit never builds, signs, publishes, re-publishes, or edits `kind: 1337` events.
- **Read-only display everywhere encountered:**
  - Snippets list (`My snippets` and `Community snippets` on `/git`),
  - Snippet card (`CodeSnippetCard.svelte`),
  - Full snippet viewer modal (`CodeSnippetViewerModal.svelte`),
  - Inline quotes (`ContentQuote.svelte`),
  - Feed / generic event rendering (`EventRenderer.svelte` → `GitCodeSnippetComponent.svelte`).
- **Labelling:** Every rendered `kind: 1337` item MUST be labelled `"NIP-C0 (read-only)"` (in contrast to `"Snippet"` for `kind: 1623` code snippets and `"Diff"` for `kind: 1623` diff permalinks).
- **Allowed actions on `kind: 1337` items:** View (card preview, expand / full viewer modal, open in repo when `a` + `file` are present) and copy (copy source code, copy `nevent` link). No edit, no re-publish, and no community curation actions.
- **Read-only tag parsing (`parseCodeSnippetMeta`):** Reads `name`, `description`, `l`, `extension`, `a`, `repo`, `commit`, `refs/heads/<branch>`, `file` (fallback `path`/`f`), and `lines` (fallback `line`).

---

## 5. Snippets List Queries & Labels (`/git` Snippets Tab)

Both **My snippets** and **Community snippets** show canonical `kind: 1623` events plus any read-only `kind: 1337` events found:

- **My snippets (Personal):**
  - Primary filter: `{ kinds: [1623], authors: [<user-pubkey>], limit: 50 }`
  - Read-only NIP-C0 filter: `{ kinds: [1337], authors: [<user-pubkey>], limit: 50 }`
  - Relays: normalized `[...repoAnnouncementRelays, ...userOutboxRelays, ...GIT_RELAYS]` (`bookmarkRelays`).
- **Community snippets:**
  - Targeted publications: `{ kinds: [30222], "#h": [<community-id>], "#k": ["1623", "1337"], limit: 50 }`, filtered to authorized community writers (`Code-curator` / `permalink` writers for `1623`, and only communities whose `32222` definition explicitly declares `1337` for `k="1337"`), then resolving referenced originals via bounded `loadBoundedCommunityHistory` (with relay hints).
  - Direct community snippets (if published directly with community `h`): `{ kinds: [1623, 1337], "#h": [<community-id>], limit: 50 }`, filtered locally to authorized `Code-curator` (`1623`) community writer pubkeys.
- **Combined presentation & labels:**
  - Deduplicates by `event.id` and sorts newest-first (`created_at` desc, tie-break by `id`).
  - Scope filter supports `All`, `Personal`, and `Community`.
  - Each item displays scope badges (`"Community"` and/or `"Personal"`) alongside its format badge:
    - `kind: 1623` code snippet → `"Snippet"`
    - `kind: 1623` diff permalink (`parent-commit` tag present) → `"Diff"`
    - `kind: 1337` NIP-C0 snippet → `"NIP-C0 (read-only)"`
