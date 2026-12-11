/**
 * Feature entitlement abstraction.
 *
 * Every feature is UNLOCKED in the current release. This module is the seam
 * through which a build could switch features on or off without restructuring
 * the engine or UI. There is deliberately
 * no payment processing, license server, account registration, artificial
 * limit or network-based validation here.
 */

export const FEATURES = {
  basic_comment_deletion: 'Basic comment deletion',
  unlimited_bulk_operations: 'Unlimited bulk operations',
  advanced_filtering: 'Advanced filtering',
  additional_platforms: 'Additional social media platforms',
  comment_scrambling: 'Comment scrambling',
  custom_replacement_text: 'Custom replacement text',
  multiple_accounts: 'Multiple account management',
  advanced_backups: 'Advanced backups',
  scheduled_cleanup: 'Scheduled cleanup',
  footprint_reports: 'Digital footprint reports',
} as const;

export type FeatureId = keyof typeof FEATURES;

export const ALL_FEATURES = Object.keys(FEATURES) as FeatureId[];

export interface EntitlementSnapshot {
  edition: 'development' | 'free' | 'pro' | 'pro_plus';
  features: Record<FeatureId, boolean>;
  /** Maximum items per bulk job; null = unlimited. */
  maxItemsPerJob: number | null;
}

export interface EntitlementProvider {
  has(feature: FeatureId): boolean;
  snapshot(): EntitlementSnapshot;
}

/** The only provider shipped today: everything unlocked, no limits. */
export class UnlockedEntitlements implements EntitlementProvider {
  has(_feature: FeatureId): boolean {
    return true;
  }

  snapshot(): EntitlementSnapshot {
    const features = Object.fromEntries(ALL_FEATURES.map((f) => [f, true])) as Record<FeatureId, boolean>;
    return { edition: 'development', features, maxItemsPerJob: null };
  }
}

export class EntitlementError extends Error {
  readonly feature: FeatureId;
  constructor(feature: FeatureId) {
    super(`"${FEATURES[feature]}" is not available in this edition.`);
    this.name = 'EntitlementError';
    this.feature = feature;
  }
}

export function requireFeature(provider: EntitlementProvider, feature: FeatureId): void {
  if (!provider.has(feature)) throw new EntitlementError(feature);
}
