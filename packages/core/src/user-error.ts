/** An error whose message is written for the user. Any other error is logged, never shown. */
export class UserError extends Error {
  override name = "UserError";
}
