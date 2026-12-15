<script lang="ts">
  import {getPublicKey} from "nostr-tools"
  import {npubEncode, nsecEncode} from "nostr-tools/nip19"
  import {encrypt} from "nostr-tools/nip49"
  import {loginWithNip01} from "@welshman/app"
  import {hexToBytes} from "@welshman/lib"
  import {makeProfile, makeSecret} from "@welshman/util"
  import Key from "@assets/icons/key-minimalistic.svg?dataurl"
  import Copy from "@assets/icons/copy.svg?dataurl"
  import ArrowDown from "@assets/icons/arrow-down.svg?dataurl"
  import AltArrowLeft from "@assets/icons/alt-arrow-left.svg?dataurl"
  import AltArrowRight from "@assets/icons/alt-arrow-right.svg?dataurl"
  import Eye from "@assets/icons/eye.svg?dataurl"
  import EyeClosed from "@assets/icons/eye-closed.svg?dataurl"
  import UserPlus from "@assets/icons/user-plus.svg?dataurl"
  import UserRounded from "@assets/icons/user-rounded.svg?dataurl"
  import ShieldWarning from "@assets/icons/shield-warning.svg?dataurl"
  import {preventDefault, saveTextFile} from "@lib/html"
  import Icon from "@lib/components/Icon.svelte"
  import Button from "@lib/components/Button.svelte"
  import Field from "@lib/components/Field.svelte"
  import Spinner from "@lib/components/Spinner.svelte"
  import InputProfilePicture from "@app/components/InputProfilePicture.svelte"
  import LogIn from "@app/components/LogIn.svelte"
  import {PROFILE_PUBLISH_RETRY_MESSAGE, updateProfile} from "@app/core/commands"
  import {pushModal} from "@app/util/modal"
  import {validateNewPassphrase} from "@app/util/passphrase"
  import {cleanupBackupCopy} from "@app/util/secret-file"
  import {clip, pushToast} from "@app/util/toast"

  type Props = {
    communityName: string
    onSignupStart?: () => void
    onSignupComplete?: () => void
  }

  const {communityName, onSignupStart, onSignupComplete}: Props = $props()

  type OnboardingMode = "choose" | "profile" | "backup"

  const sharedBackupCopy = `
  Most online services keep track of users by giving them a username and password. This gives the
  service total control over their users, allowing them to ban them at any time, or sell their activity.

  On Nostr, you control your own identity and social data, through the magic of cryptography. The basic
  idea is that you have a public key, which acts as your user ID, and a private key which allows you to
  prove your identity.

  It's very important to keep your private key secret because it grants permanent and complete access to your
  account.
  `

  let mode = $state<OnboardingMode>("choose")
  let secret = $state("")
  let generatedPubkey = $state("")
  let name = $state("")
  let picture = $state("")
  let uploadingPicture = $state(false)
  let profileError = $state("")

  let usePassword = $state(false)
  let passphrase = $state("")
  let passphraseConfirm = $state("")
  let showPassphrase = $state(false)
  let showPassphraseConfirm = $state(false)
  let didSaveBackup = $state(false)
  let backupMethod = $state<"" | "copied" | "saved-file" | "downloaded" | "manual">("")
  let backupError = $state("")
  let revealedKeyText = $state("")
  let copyingBackup = $state(false)
  let downloadingBackup = $state(false)
  let confirmedBackup = $state(false)
  let publishing = $state(false)
  let publishError = $state("")
  let loggedInLocally = $state(false)
  let backupRevision = 0
  let revealedKeyRevision = -1

  const generatedNpub = $derived(generatedPubkey ? npubEncode(generatedPubkey) : "")
  const backupActionPending = $derived(copyingBackup || downloadingBackup)
  const canContinueAfterBackup = $derived(
    didSaveBackup && confirmedBackup && !backupActionPending && !publishing,
  )

  const openLogin = () => {
    pushModal(LogIn)
  }

  const startCreateAccount = () => {
    if (!secret) {
      // Reuse the app's existing key generation path (same as SignUpProfile.svelte).
      secret = makeSecret()
      generatedPubkey = getPublicKey(hexToBytes(secret))
    }
    profileError = ""
    mode = "profile"
  }

  const continueToBackup = () => {
    profileError = ""
    const trimmedName = name.trim()
    if (!trimmedName) {
      profileError = "Enter a name to continue."
      return
    }
    if (picture.trim() && !/^https?:\/\//i.test(picture.trim())) {
      profileError = "Profile image URL must start with http:// or https://."
      return
    }
    mode = "backup"
  }

  const invalidateBackup = () => {
    backupRevision += 1
    revealedKeyRevision = -1
    didSaveBackup = false
    backupMethod = ""
    backupError = ""
    revealedKeyText = ""
    confirmedBackup = false
  }

  const captureBackupSnapshot = () => ({
    revision: backupRevision,
    secret,
    usePassword,
    passphrase,
    passphraseConfirm,
  })

  const isBackupSnapshotCurrent = (snapshot: ReturnType<typeof captureBackupSnapshot>) =>
    backupRevision === snapshot.revision &&
    secret === snapshot.secret &&
    usePassword === snapshot.usePassword &&
    passphrase === snapshot.passphrase &&
    passphraseConfirm === snapshot.passphraseConfirm

  const toggleUsePassword = () => {
    usePassword = !usePassword
    invalidateBackup()
  }

  const buildBackupSecret = (): {keyText: string; encrypted: boolean} | undefined => {
    if (!secret) return undefined

    if (usePassword) {
      const passphraseError = validateNewPassphrase(passphrase, passphraseConfirm)
      if (passphraseError) {
        pushToast({theme: "error", message: passphraseError})
        return undefined
      }

      // Reuse NIP-49 encryption path (same as SignUpKey.svelte).
      return {keyText: encrypt(hexToBytes(secret), passphrase), encrypted: true}
    }

    return {keyText: nsecEncode(hexToBytes(secret)), encrypted: false}
  }

  const copyBackupKey = async () => {
    if (copyingBackup) return
    const snapshot = captureBackupSnapshot()
    const built = buildBackupSecret()
    if (!built) return

    copyingBackup = true
    backupError = ""

    try {
      const copied = await clip(built.keyText)
      if (!isBackupSnapshotCurrent(snapshot)) return
      if (!copied) {
        backupError =
          "Could not copy to clipboard automatically. Reveal your key below to copy it manually, or download the backup file."
        return
      }

      didSaveBackup = true
      backupMethod = "copied"
    } finally {
      copyingBackup = false
    }
  }

  const downloadBackupKey = async () => {
    if (downloadingBackup) return
    const snapshot = captureBackupSnapshot()
    const built = buildBackupSecret()
    if (!built) return

    downloadingBackup = true
    backupError = ""

    const instructions = built.encrypted
      ? `
      This file contains a backup of your Nostr secret key, encrypted using
      a passphrase you chose when you signed up.

      ${sharedBackupCopy}

      Your encrypted private key is:

      ${built.keyText}

      To use it to log in to other Nostr apps, find a Nostr Signer app (https://nostrapps.com/#signers is a good
      place to look), and import your key.
      `
      : `
      This file contains a backup of your Nostr secret key.

      ${sharedBackupCopy}

      Your private key is:

      ${built.keyText}

      To use it to log in to other Nostr apps, find a Nostr Signer app (https://nostrapps.com/#signers is a good
      place to look), and import your key.
      `

    try {
      const result = await saveTextFile("Nostr Secret Key.txt", cleanupBackupCopy(instructions))
      if (!isBackupSnapshotCurrent(snapshot)) return
      if (!result.saved) {
        if (result.method === "cancelled") {
          backupError = "File save was cancelled. Save your key before continuing."
        } else {
          backupError =
            "Could not save the backup file. Reveal your key below to copy it manually, or try copying to clipboard."
          pushToast({theme: "error", message: "Could not download backup file."})
        }
        return
      }

      didSaveBackup = true
      backupMethod = result.method === "file-picker" ? "saved-file" : "downloaded"
      pushToast({
        theme: "success",
        message:
          result.method === "file-picker"
            ? "Backup key file saved."
            : "Backup key download started. Verify the saved file before continuing.",
      })
    } catch {
      if (!isBackupSnapshotCurrent(snapshot)) return
      backupError =
        "Could not save the backup file. Reveal your key below to copy it manually, or try copying to clipboard."
      pushToast({theme: "error", message: "Could not download backup file."})
    } finally {
      downloadingBackup = false
    }
  }

  const toggleRevealBackupKey = () => {
    if (revealedKeyText) {
      revealedKeyText = ""
      revealedKeyRevision = -1
      return
    }

    const built = buildBackupSecret()
    if (!built) return

    backupError = ""
    revealedKeyText = built.keyText
    revealedKeyRevision = backupRevision
  }

  const confirmManualBackup = () => {
    if (!revealedKeyText || revealedKeyRevision !== backupRevision || backupActionPending) return
    didSaveBackup = true
    backupMethod = "manual"
    backupError = ""
  }

  const finishSignup = async () => {
    if (!canContinueAfterBackup || !secret) return

    publishing = true
    publishError = ""
    onSignupStart?.()

    if (!loggedInLocally) {
      loginWithNip01(secret)
      loggedInLocally = true
    }

    const profile = makeProfile({
      name: name.trim(),
      ...(picture.trim() ? {picture: picture.trim()} : {}),
    })

    try {
      await updateProfile({profile})
      pushToast({theme: "success", message: "Account created and profile published."})
      onSignupComplete?.()
    } catch (error) {
      const message = `${error instanceof Error ? error.message : "Profile publish failed."} ${PROFILE_PUBLISH_RETRY_MESSAGE}`
      publishError = message
      pushToast({theme: "error", message})
    } finally {
      publishing = false
    }
  }
</script>

<section class="card2 bg-alt flex flex-col gap-4 p-4 shadow-md sm:p-6" data-testid="invite-auth">
  {#if mode === "choose"}
    <div>
      <h2 class="text-xl font-semibold">Continue to join {communityName}</h2>
      <p class="mt-1 text-sm opacity-75">
        Your Nostr identity lets you apply, participate, and sign in on mobile with the same key.
      </p>
    </div>

    <div class="grid gap-3 sm:grid-cols-2">
      <Button
        class="btn btn-primary h-auto min-h-12 flex-col gap-1 py-3"
        data-testid="invite-create-account-btn"
        onclick={startCreateAccount}>
        <span class="flex items-center gap-2 font-semibold">
          <Icon icon={UserPlus} size={5} />
          Create account
        </span>
        <span class="text-xs font-normal opacity-80">New to Nostr? Generate a key in your browser.</span>
      </Button>

      <Button
        class="btn btn-neutral h-auto min-h-12 flex-col gap-1 py-3"
        data-testid="invite-login-btn"
        onclick={openLogin}>
        <span class="flex items-center gap-2 font-semibold">
          <Icon icon={Key} size={5} />
          Log in
        </span>
        <span class="text-xs font-normal opacity-80">Extension, remote signer / Amber, or key paste.</span>
      </Button>
    </div>
  {:else if mode === "profile"}
    <form class="flex flex-col gap-4" onsubmit={preventDefault(continueToBackup)}>
      <div>
        <h2 class="text-xl font-semibold">Create your Nostr account</h2>
        <p class="mt-1 text-sm opacity-75">
          Step 1 of 2: Choose a name and optional profile picture.
        </p>
      </div>

      <div class="flex flex-col items-center gap-3">
        <InputProfilePicture bind:url={picture} bind:uploading={uploadingPicture} />
        <input
          aria-label="Profile image URL"
          class="input input-bordered w-full"
          type="url"
          placeholder="Profile image URL (optional)"
          bind:value={picture} />
      </div>

      <Field error={profileError}>
        {#snippet label()}
          <p>Name <span class="text-error">*</span></p>
        {/snippet}
        {#snippet input()}
          <label class="input input-bordered flex w-full items-center gap-2">
            <Icon icon={UserRounded} />
            <input
              aria-label="Display name"
              bind:value={name}
              class="min-w-0 grow"
              type="text"
              required
              pattern=".*\S.*"
              autocomplete="nickname"
              placeholder="What should people call you?" />
          </label>
        {/snippet}
        {#snippet info()}
          {#if generatedNpub}
            <p class="break-all text-xs opacity-70">
              New public key: <code>{generatedNpub}</code>
            </p>
          {/if}
        {/snippet}
      </Field>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-2">
        <Button class="btn btn-ghost" onclick={() => (mode = "choose")} disabled={uploadingPicture}>
          <Icon icon={AltArrowLeft} />
          Back
        </Button>
        <Button type="submit" class="btn btn-primary" disabled={uploadingPicture || !name.trim()}>
          Continue to key backup
          <Icon icon={AltArrowRight} />
        </Button>
      </div>
    </form>
  {:else}
    <form class="flex flex-col gap-4" onsubmit={preventDefault(finishSignup)}>
      <div>
        <h2 class="text-xl font-semibold">Back up your private key</h2>
        <p class="mt-1 text-sm opacity-75">
          Step 2 of 2: Save your private key before continuing. Budabit cannot recover lost keys.
        </p>
      </div>

      <div class="rounded-box border border-warning/40 bg-warning/10 p-3 text-sm">
        <div class="flex items-center gap-2 font-semibold">
          <Icon icon={ShieldWarning} />
          Mandatory backup
        </div>
        <p class="mt-1 opacity-80">
          Your private key is the only way to sign in again or use your account in the Budabit
          mobile app. Save it in a password manager or offline backup now.
        </p>
      </div>

      {#if usePassword}
        <Field>
          {#snippet label()}
            <p>Encryption passphrase (NIP-49) <span class="text-error">*</span></p>
          {/snippet}
          {#snippet input()}
            <label class="input input-bordered flex w-full items-center gap-2">
              <Icon icon={Key} />
              <input
                bind:value={passphrase}
                oninput={invalidateBackup}
                disabled={backupActionPending || publishing}
                class="grow"
                type={showPassphrase ? "text" : "password"}
                autocomplete="new-password" />
              <button
                type="button"
                class="btn btn-square btn-ghost btn-xs"
                aria-label={showPassphrase ? "Hide passphrase" : "Show passphrase"}
                onclick={() => (showPassphrase = !showPassphrase)}>
                <Icon icon={showPassphrase ? EyeClosed : Eye} />
              </button>
            </label>
          {/snippet}
          {#snippet info()}
            <p>Use at least 12 characters. This passphrase is not recoverable.</p>
          {/snippet}
        </Field>

        <Field>
          {#snippet label()}
            <p>Confirm passphrase <span class="text-error">*</span></p>
          {/snippet}
          {#snippet input()}
            <label class="input input-bordered flex w-full items-center gap-2">
              <Icon icon={Key} />
              <input
                bind:value={passphraseConfirm}
                oninput={invalidateBackup}
                disabled={backupActionPending || publishing}
                class="grow"
                type={showPassphraseConfirm ? "text" : "password"}
                autocomplete="new-password" />
              <button
                type="button"
                class="btn btn-square btn-ghost btn-xs"
                aria-label={showPassphraseConfirm ? "Hide passphrase" : "Show passphrase"}
                onclick={() => (showPassphraseConfirm = !showPassphraseConfirm)}>
                <Icon icon={showPassphraseConfirm ? EyeClosed : Eye} />
              </button>
            </label>
          {/snippet}
        </Field>
      {/if}

      <div class="grid gap-2 sm:grid-cols-2">
        <Button
          class="btn {didSaveBackup ? 'btn-neutral' : 'btn-primary'}"
          data-testid="invite-download-key-btn"
          disabled={downloadingBackup || copyingBackup || publishing}
          onclick={downloadBackupKey}>
          <Icon icon={ArrowDown} />
          {usePassword ? "Download encrypted key" : "Download key file"}
        </Button>
        <Button
          class="btn btn-outline"
          data-testid="invite-copy-key-btn"
          disabled={copyingBackup || downloadingBackup || publishing}
          onclick={copyBackupKey}>
          <Icon icon={Copy} />
          {usePassword ? "Copy ncryptsec" : "Copy nsec"}
        </Button>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <Button
          class="btn btn-link btn-sm px-0 no-underline"
          data-testid="invite-reveal-key-btn"
          disabled={backupActionPending || publishing}
          onclick={toggleRevealBackupKey}>
          <Icon icon={revealedKeyText ? EyeClosed : Eye} size={4} />
          {revealedKeyText ? "Hide key" : "Reveal key to save manually"}
        </Button>
        <Button
          class="btn btn-link btn-sm px-0 no-underline"
          disabled={backupActionPending || publishing}
          onclick={toggleUsePassword}>
          {#if usePassword}
            Use plain nsec instead
          {:else}
            Protect backup with a password (NIP-49 ncryptsec)
          {/if}
        </Button>
      </div>

      {#if revealedKeyText}
        <div
          class="flex flex-col gap-2 rounded-box border border-base-content/15 bg-base-200/70 p-3"
          data-testid="invite-revealed-key-box">
          <textarea
            readonly
            rows="3"
            aria-label={usePassword ? "Encrypted private key (ncryptsec)" : "Private key (nsec)"}
            value={revealedKeyText}
            class="textarea textarea-bordered w-full break-all font-mono text-xs"
            onclick={event => event.currentTarget.select()}></textarea>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-xs opacity-75">
              Select and copy or write down your {usePassword ? "ncryptsec" : "nsec"} in a safe
              place, then confirm below.
            </p>
            <Button
              class="btn btn-neutral btn-xs"
              data-testid="invite-manual-saved-btn"
              disabled={backupActionPending || publishing}
              onclick={confirmManualBackup}>
              I saved it
            </Button>
          </div>
        </div>
      {/if}

      {#if backupError}
        <p
          role="alert"
          class="rounded-box border border-error/40 bg-error/10 p-3 text-xs text-error"
          data-testid="invite-backup-error">
          {backupError}
        </p>
      {/if}

      <label
        class="flex cursor-pointer items-start gap-3 rounded-box border border-base-content/15 bg-base-200/50 p-3 text-sm"
        class:opacity-60={!didSaveBackup}>
        <input
          type="checkbox"
          class="checkbox checkbox-primary mt-0.5"
          data-testid="invite-backup-confirm"
          disabled={!didSaveBackup || backupActionPending || publishing}
          bind:checked={confirmedBackup} />
        <span>
          <span class="block font-semibold">I have backed up my private key</span>
          <span class="block text-xs opacity-75">
            {#if didSaveBackup && backupMethod === "downloaded"}
              Verify that "Nostr Secret Key.txt" finished downloading and is stored safely before
              continuing.
            {:else if didSaveBackup}
              Confirm you saved your {usePassword ? "ncryptsec and passphrase" : "nsec"} in a safe
              place before continuing.
            {:else}
              Download, copy, or reveal and confirm saving your key above to unlock this
              confirmation.
            {/if}
          </span>
        </span>
      </label>

      {#if publishError}
        <p role="alert" class="rounded-box border border-error/40 bg-error/10 p-3 text-sm text-error">
          {publishError}
        </p>
      {/if}

      <div class="flex flex-wrap items-center justify-between gap-2 pt-2">
        <Button
          class="btn btn-ghost"
          disabled={publishing || loggedInLocally}
          onclick={() => (mode = "profile")}>
          <Icon icon={AltArrowLeft} />
          Back
        </Button>
        <div class="flex flex-wrap items-center gap-2">
          {#if publishError && loggedInLocally}
            <Button class="btn btn-neutral btn-sm" onclick={() => onSignupComplete?.()}>
              Continue anyway
            </Button>
          {/if}
          <Button
            type="submit"
            class="btn btn-primary"
            data-testid="invite-finish-signup-btn"
            disabled={!canContinueAfterBackup}>
            <Spinner loading={publishing}>
              {publishError ? "Retry publishing profile" : "Publish profile & continue"}
            </Spinner>
            <Icon icon={AltArrowRight} />
          </Button>
        </div>
      </div>
    </form>
  {/if}
</section>
