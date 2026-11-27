import type { GitCheckoutFailure } from '@glink/protocol/git';

export class GitCheckoutError extends Error {
  constructor(message: string, checkout: GitCheckoutFailure) {
    super(message);
    this.checkout = checkout;
  }

  readonly checkout: GitCheckoutFailure;
}
