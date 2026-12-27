/**
 * Starts writing to the clipboard synchronously. Throws when the Clipboard API
 * is unavailable, and returns a rejected promise when the browser refuses the write.
 */
export function copyToClipboard(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}
