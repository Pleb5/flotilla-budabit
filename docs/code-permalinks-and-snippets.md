# BudaBit Code Permalinks and NIP-C0 Snippets Specification

This document is the canonical reference for BudaBit Web's code/diff permalink formats and NIP-C0 (`kind: 1337`) code snippet event format. BudaBit Mobile and other clients MUST match these formats for interoperability.

---

## 1. URL Permalink Formats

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

## 2. Nostr Permalink Event (`kind: 1623`)

BudaBit Web publishes Git permalinks as `kind: 1623` (`GIT_PERMALINK`).

### 2.1 Code Permalink Tag Order (`FileView.svelte`)

1. `["a", "30617:<repo-owner-pubkey>:<repo-id>", "<relay-hint>"]` — NIP-34 repo coordinate (3rd element omitted if no relay hint).
2. `["repo", "<repo-web-or-clone-url>"]` — first web URL (`repo.web[0]`) or clone URL (`repo.clone[0]`), when present.
3. `["refs/heads/<branch>", "<commit-sha>"]` — branch ref pinned to commit SHA (when both `branch` and `commit` are known).
4. `["commit", "<commit-sha>"]` — 40-char commit SHA (when known).
5. `["file", "<repo-relative-path>"]` — repo-relative file path.
6. `["lines", "<start>"]` or `["lines", "<start>", "<end>"]` — 1-based inclusive line numbers (2nd line omitted when single line; included when `end !== start`).
7. `["l", "<language>"]` — lowercase language identifier (when detected).

`content`: exact selected source lines joined by `\n` (or full file content if no range was selected).

### 2.2 Diff Permalink Tag Order (`DiffViewer.svelte` / `SplitDiff.svelte`)

1. `["a", "30617:<repo-owner-pubkey>:<repo-id>", "<relay-hint>"]`
2. `["repo", "<repo-web-or-clone-url>"]`
3. `["commit", "<commit-sha>"]`
4. `["refs/heads/<branch>", "<commit-sha>"]` (when commit matches a known branch head)
5. `["parent-commit", "<parent-sha>"]` (marks the permalink as a diff permalink)
6. `["file", "<repo-relative-path>"]`
7. `["lines", "<start>"]` or `["lines", "<start>", "<end>"]`
8. `["l", "<language>"]`

`content`: selected diff lines prefixed with `+`, `-`, or ` `.

### 2.3 Example `kind: 1623` Code Permalink Event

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
    ["l", "typescript"]
  ]
}
```

> Compatibility note: Readers also accept legacy/manual tags `path` or `f` as fallbacks for `file`, and `line` (or `"start-end"` in `lines[1]`) as fallbacks for `lines`.

---

## 3. NIP-C0 Code Snippet Event (`kind: 1337`)

BudaBit Web publishes code snippets per NIP-C0 as `kind: 1337` (`CODE_SNIPPET_KIND` / `GIT_CODE_SNIPPET`).

### 3.1 Content

`content` MUST be the exact selected lines (UTF-8 plain source text, joined with `\n`).

### 3.2 Exact Tag Set and Order (`buildCodeSnippetTags` in `src/app/util/code-snippets.ts`)

Tags are emitted in this exact deterministic order (optional tags omitted when empty):

| # | Tag | Required? | Description |
|---|-----|-----------|-------------|
| 1 | `["l", "<language>"]` | When known | Lowercase NIP-C0 programming language identifier (e.g. `typescript`, `svelte`, `rust`, `kotlin`). |
| 2 | `["name", "<name>"]` | Recommended | Snippet name; defaults to the file basename (e.g. `FileView.svelte`), user-editable. |
| 3 | `["extension", "<ext>"]` | When file has ext | Lowercase file extension without leading `.` (e.g. `ts`, `svelte`, `kt`). |
| 4 | `["description", "<description>"]` | Optional | User-provided description of the snippet. |
| 5 | `["a", "30617:<repo-owner-pubkey>:<repo-id>", "<relay-hint>"]` | When from repo | NIP-34 repository coordinate; 3rd element omitted if no relay hint. |
| 6 | `["repo", "<repo-url-or-address>"]` | When from repo | NIP-C0 `repo` tag: `repo.web[0]` or `repo.clone[0]`, falling back to `30617:<owner>:<id>`. |
| 7 | `["commit", "<commit-sha>"]` | When known | Commit SHA the selected lines were read from. |
| 8 | `["refs/heads/<branch>", "<commit-sha>"]` | When branch & commit known | Branch ref pinned to commit SHA. |
| 9 | `["file", "<repo-relative-path>"]` | When from repo | Repo-relative file path (e.g. `src/app/util/code-snippets.ts`). |
| 10 | `["lines", "<start>"]` or `["lines", "<start>", "<end>"]` | When range selected | 1-based inclusive line number(s); 3rd element omitted for a single line. |

### 3.3 Example `kind: 1337` Code Snippet Event (Personal)

```json
{
  "kind": 1337,
  "created_at": 1765775100,
  "pubkey": "<author-hex-pubkey>",
  "content": "export const extractFileExtension = (filenameOrPath: string): string => {\n  const base = (filenameOrPath || \"\").split(\"/\").pop() || \"\"\n  const dotIndex = base.lastIndexOf(\".\")\n  if (dotIndex <= 0 || dotIndex === base.length - 1) return \"\"\n  return base.slice(dotIndex + 1).toLowerCase()\n}",
  "tags": [
    ["l", "typescript"],
    ["name", "code-snippets.ts"],
    ["extension", "ts"],
    ["description", "Extract lowercase file extension without leading dot"],
    ["a", "30617:<repo-owner-hex>:budabit", "wss://relay.damus.io"],
    ["repo", "https://github.com/Pleb5/flotilla-budabit"],
    ["commit", "f6cd1c875d835439d4003111c9247af37cb99503"],
    ["refs/heads/dev", "f6cd1c875d835439d4003111c9247af37cb99503"],
    ["file", "src/app/util/code-snippets.ts"],
    ["lines", "66", "71"]
  ]
}
```

---

## 4. Community Targeting & Relay Publishing (`kind: 30222`)

Both `kind: 1623` permalinks (`publishPermalinkToDestinations`) and `kind: 1337` code snippets (`publishCodeSnippetToDestinations`) share BudaBit's Communikey targeting protocol:

1. **Personal publication** (no `h` tag):
   - Signed by the active user's signer via `publishThunk`.
   - Published to normalized `[...repoRelays, ...userOutboxRelays, ...GIT_RELAYS]` (for `1623`, repo-scoped `baseRelays`).
2. **Community-targeted publication** (for each selected community):
   - A community-scoped copy of the `kind: 1337` (or `kind: 1623`) event is created with `["h", "<targetingId>"]` prepended to `tags` (where `<targetingId>` is a random ID).
   - Signed and published to `[...communityRelays, ...baseRelays]`.
   - A companion `kind: 30222` (`TARGETED_PUBLICATION_KIND`) event is signed and published to `[...communityRelays, ...baseRelays]` with:
     - `["d", "<targetingId>"]`
     - `["k", "1337"]` (or `"1623"`)
     - `["e", "<published-event-id>", "<community-relay>", "<author-pubkey>"]`
     - `["h", "<community-id>"]`
     - `["a", "32222:<community-owner-pubkey>:<community-id>", "<community-relay>"]`
3. **Permissions**:
   - New communities include `{ kind: 1337 }` alongside `{ kind: 30617 }` and `{ kind: 1623 }` in the `Code-curator` section.
   - For existing live `kind: 32222` community definitions that authorize `Code-curator` with `1623` only, clients fall back to `1623` (`permalink`) authorization when checking `1337` (`snippet`) curation permissions.

---

## 5. Query Filters & Bounds

- **My Snippets** (`kind: 1337`, plus legacy personal `kind: 1623` on `/git`):
  - Filter: `{ kinds: [1337], authors: [<user-pubkey>], limit: 50 }` (and `{ kinds: [1623], authors: [<user-pubkey>], limit: 50 }`).
  - Relays: normalized `[...repoAnnouncementRelays, ...userOutboxRelays, ...GIT_RELAYS]`.
- **Community Snippets**:
  - Targeted publications: `{ kinds: [30222], "#h": [<community-id>], "#k": ["1337", "1623"], limit: 50 }`, filtered by authorized community writers, then resolving referenced originals via bounded `loadBoundedCommunityHistory` (with relay hints).
  - Direct community snippets (if published directly with community `h`): `{ kinds: [1337], "#h": [<community-id>], limit: 50 }`, filtered by authorized community writers.
- Combined Snippets tab deduplicates by `event.id`, sorts newest-first (`created_at` desc), and labels items with `"Personal"` and/or `"Community"`.
