import type {Component} from "svelte"
import {writable} from "svelte/store"
import {randomId} from "@welshman/lib"
import {copyTextToClipboard} from "@lib/html"
import {getCopySuccessMessage} from "@nostr-git/ui/clipboard"

export type ToastParams = {
  message?: string
  timeout?: number
  theme?: "error" | "success" | "info" | "warning"
  children?: {
    component: Component<any>
    props: Record<string, any>
  }
  action?: {
    message: string
    onclick: () => void
  }
}

export type Toast = ToastParams & {
  id: string
}

export const toast = writable<Toast[]>([])

const MAX_TOASTS = 3

export const pushToast = (params: ToastParams) => {
  const id = randomId()

  toast.update(list => {
    const next = [...list, {id, ...params}]
    if (next.length > MAX_TOASTS) {
      return next.slice(next.length - MAX_TOASTS)
    }
    return next
  })

  const timeout = params.timeout ?? 5000

  if (timeout > 0) {
    setTimeout(() => popToast(id), timeout)
  }

  return id
}

export const popToast = (id: string) => toast.update(list => list.filter(item => item.id !== id))

export const clip = async (
  value: string,
  message = getCopySuccessMessage(value),
): Promise<boolean> => {
  const copied = await copyTextToClipboard(value)
  if (copied) {
    pushToast({message})
  } else {
    pushToast({theme: "error", message: "Could not copy to clipboard."})
  }
  return copied
}
