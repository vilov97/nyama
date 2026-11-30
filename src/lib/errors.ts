/**
 * The message of a failure, whatever shape it has. Database errors arrive as
 * plain objects with a `message`, not always as Error instances, and their
 * text is written for the person at the screen (see the *_register, stock_*
 * and order_set_paid functions), so it is shown as is.
 */
export function errorText(e: unknown, fallback: string): string {
  if (e && typeof e === "object" && "message" in e) {
    const message = (e as { message?: unknown }).message;
    if (typeof message === "string" && message.trim() !== "") return message;
  }
  return fallback;
}
