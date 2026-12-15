import {get} from "svelte/store"
import {
  messagingRelayListsByPubkey,
  pubkey,
  publishThunk,
  repository,
  signer,
  waitForAnyRelayAck,
} from "@welshman/app"
import {makeEvent, type EventTemplate, type TrustedEvent} from "@welshman/util"
import {
  DM_KIND,
  checkDmInboxRelayList,
  getDmPublishRelays,
  getDmRelayUrls,
  messagingRelayHints,
} from "@app/core/dm"
import {signEventForPublication} from "@app/core/publication"
import {userSettingsValues} from "@app/core/state"
import {normalizePubkey} from "@app/util/pubkeys"

export const sendDirectMessage = async ({
  recipientPubkey,
  content,
}: {
  recipientPubkey: string
  content: string
}) => {
  const sender = normalizePubkey(pubkey.get() || "")
  const recipient = normalizePubkey(recipientPubkey)
  const message = content.trim()

  if (!sender) throw new Error("Log in before sending a direct message.")
  if (!recipient) throw new Error("Invalid recipient public key.")
  if (!message) throw new Error("Message content is empty.")

  const hints = get(messagingRelayHints)
  const relayLists = get(messagingRelayListsByPubkey)
  let selfInboxRelays = getDmRelayUrls(relayLists.get(sender))
  let recipientInboxRelays = getDmRelayUrls(relayLists.get(recipient))

  if (selfInboxRelays.length === 0) {
    await checkDmInboxRelayList(sender, hints)
    selfInboxRelays = getDmRelayUrls(get(messagingRelayListsByPubkey).get(sender))
  }

  if (recipientInboxRelays.length === 0) {
    await checkDmInboxRelayList(recipient, hints)
    recipientInboxRelays = getDmRelayUrls(get(messagingRelayListsByPubkey).get(recipient))
  }

  if (selfInboxRelays.length === 0 && recipientInboxRelays.length === 0) {
    throw new Error(
      "Both you and the recipient must configure a DM inbox relay before sending direct messages.",
    )
  }

  if (selfInboxRelays.length === 0) {
    throw new Error("Configure a DM inbox relay in Settings before sending direct messages.")
  }

  if (recipientInboxRelays.length === 0) {
    throw new Error("The recipient has not configured a DM inbox relay yet.")
  }

  const sendRelays = getDmPublishRelays(selfInboxRelays, recipientInboxRelays)
  if (sendRelays.length === 0) {
    throw new Error("No DM publish relays are available.")
  }

  const activeSigner = signer.get()
  if (!activeSigner) {
    throw new Error("No signer available to encrypt and send direct messages.")
  }

  const encrypted = await activeSigner.nip44.encrypt(recipient, message)
  if (normalizePubkey(pubkey.get() || "") !== sender || signer.get() !== activeSigner) {
    throw new Error("Account changed. Message was not sent.")
  }

  const template: EventTemplate = makeEvent(DM_KIND, {
    content: encrypted,
    tags: [["p", recipient]],
  })
  const signedEvent = await signEventForPublication(template)
  if (normalizePubkey(pubkey.get() || "") !== sender || signedEvent.pubkey !== sender) {
    throw new Error("Account changed. Message was not sent.")
  }

  const thunk = publishThunk({
    event: signedEvent,
    relays: sendRelays,
    delay: get(userSettingsValues).send_delay,
    optimistic: false,
  })

  await waitForAnyRelayAck(thunk, thunk.options.relays)
  repository.publish(thunk.event as TrustedEvent)

  return thunk.event as TrustedEvent
}
