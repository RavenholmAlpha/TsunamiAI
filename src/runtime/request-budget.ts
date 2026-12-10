/** Per-connection budget with a separately bounded control lane. No hidden queue. */
export class RequestBudget {
  private ordinary = 0;
  private control = 0;
  constructor(
    private readonly ordinaryLimit = 32,
    private readonly controlLimit = 8,
  ) {
    for (const limit of [ordinaryLimit, controlLimit])
      if (!Number.isSafeInteger(limit) || limit < 0)
        throw new RangeError(
          "Request concurrency limit must be a non-negative safe integer",
        );
  }

  acquire(method: string): (() => void) | undefined {
    const control =
      method === "approve" ||
      method === "abortRun" ||
      method === "cancelQueuedMessage";
    if (
      control
        ? this.control >= this.controlLimit
        : this.ordinary >= this.ordinaryLimit
    )
      return undefined;
    if (control) this.control++;
    else this.ordinary++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (control) this.control--;
      else this.ordinary--;
    };
  }
}
