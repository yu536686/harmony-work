type ComposerKey = Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing" | "keyCode">;

export function composerShortcut(event: ComposerKey, composing: boolean): "ime" | "send" | "other" {
  // Windows IMEs may report keyCode 229 without setting isComposing.
  if (composing || event.isComposing || event.keyCode === 229) return "ime";
  return event.key === "Enter" && !event.shiftKey ? "send" : "other";
}
