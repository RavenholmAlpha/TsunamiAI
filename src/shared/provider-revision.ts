import type { ProviderConfig } from "./contracts.js";

export function providerRevision(provider: ProviderConfig): string {
  return JSON.stringify([
    provider.id,
    provider.protocol,
    provider.baseUrl,
    provider.modelId,
    provider.contextWindow,
    provider.capabilities,
    provider.credentialRef,
    provider.enabled,
    provider.updatedAt,
  ]);
}
