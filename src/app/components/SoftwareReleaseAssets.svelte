<script lang="ts">
  import {Download} from "@lucide/svelte"
  import {
    AssetVerificationError,
    declaredAssetUrl,
    downloadVerifiedAsset,
    formatSoftwareSize,
    softwarePlatformLabel,
    type SoftwareAsset,
  } from "@app/core/software-releases"

  type Props = {
    assets: SoftwareAsset[]
    missing?: number
    label?: string
  }

  const {assets, missing = 0, label = "Release downloads"}: Props = $props()

  const downloadStatus = $state<Record<string, string>>({})
  const downloading = $state<Record<string, boolean>>({})

  async function handleDownload(event: MouseEvent, asset: SoftwareAsset, url: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return
    }
    event.preventDefault()
    if (downloading[asset.eventId]) return
    downloading[asset.eventId] = true
    downloadStatus[asset.eventId] = `Downloading ${asset.filename}…`
    try {
      const result = await downloadVerifiedAsset({
        url,
        filename: asset.filename,
        expectedHash: asset.sha256,
        expectedSize: asset.size,
        mimeType: asset.mimeType,
      })
      downloadStatus[asset.eventId] = `Saved ${result.filename} (SHA-256 verified)`
    } catch (err) {
      if (err instanceof AssetVerificationError) {
        downloadStatus[asset.eventId] = err.message
        return
      }
      // Cross-origin forge without CORS: fall back to direct browser navigation.
      downloadStatus[asset.eventId] =
        "Direct download opened in browser (verify SHA-256 locally after saving)"
      window.open(url, "_blank", "noopener,noreferrer")
    } finally {
      downloading[asset.eventId] = false
    }
  }

  const describe = (asset: SoftwareAsset) =>
    [
      asset.platforms.map(softwarePlatformLabel).join(", "),
      asset.variant,
      formatSoftwareSize(asset.size),
    ]
      .filter(Boolean)
      .join(" · ")
</script>

{#if assets.length}
  <ul class="flex flex-col gap-2" aria-label={label}>
    {#each assets as asset (asset.eventId)}
      {@const url = declaredAssetUrl(asset)}
      <li
        class="flex min-w-0 flex-col gap-2 rounded-box border border-border/60 bg-base-100 p-3 sm:flex-row sm:items-center sm:justify-between">
        <div class="min-w-0">
          <p class="break-all font-medium">{asset.filename}</p>
          <p class="text-sm opacity-75">{describe(asset) || asset.mimeType}</p>
          {#if downloadStatus[asset.eventId]}
            <p role="status" class="mt-1 text-xs opacity-75">{downloadStatus[asset.eventId]}</p>
          {/if}
          <details class="mt-1 text-xs opacity-75">
            <summary class="cursor-pointer select-none">Checksum and metadata</summary>
            <dl class="mt-1 grid grid-cols-[auto,1fr] gap-x-2 gap-y-0.5">
              <dt>SHA-256</dt>
              <dd class="break-all font-mono">{asset.sha256}</dd>
              <dt>Type</dt>
              <dd class="break-all">{asset.mimeType}</dd>
              {#if asset.commitId}
                <dt>Commit</dt>
                <dd class="break-all font-mono">{asset.commitId}</dd>
              {/if}
              <dt>Asset event</dt>
              <dd class="break-all font-mono">{asset.eventId}</dd>
            </dl>
          </details>
        </div>
        {#if url}
          <a
            class="btn btn-primary btn-sm shrink-0"
            href={url}
            target="_blank"
            rel="noreferrer noopener"
            download={asset.filename}
            aria-busy={downloading[asset.eventId] ? "true" : undefined}
            onclick={e => void handleDownload(e, asset, url)}>
            <Download class="h-4 w-4" aria-hidden="true" />
            {downloading[asset.eventId] ? "Downloading…" : "Download"}<span class="sr-only">
              {asset.filename}</span>
          </a>
        {:else}
          <span class="shrink-0 text-sm opacity-75">No download URL published</span>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
{#if missing > 0}
  <p class="text-sm opacity-75" role="status">
    {missing === 1
      ? "1 linked file is unavailable or failed validation."
      : `${missing} linked files are unavailable or failed validation.`}
  </p>
{/if}
