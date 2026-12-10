export function selectUpdatePublicKey(
  packaged: boolean,
  environmentKey: string | undefined,
  bundledKey: string | undefined,
): string | undefined {
  if (!packaged) {
    const override = environmentKey?.trim();
    if (override) return override;
  }
  const bundled = bundledKey?.trim();
  return bundled || undefined;
}
