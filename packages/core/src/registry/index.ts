import type { CapabilityStatus, OperationKind, PlatformAdapter, PlatformCapabilities, PlatformDescriptor, PlatformId } from '@ss98/shared-types';
import { operationsForCapabilities } from '@ss98/shared-types';

/**
 * Central platform capability registry. Descriptors are static metadata
 * (safe to use in UI pages); adapter factories are only registered where the
 * adapter can actually run (the background script, or a desktop process).
 */
export class PlatformRegistry {
  private readonly descriptors = new Map<PlatformId, PlatformDescriptor>();
  private readonly factories = new Map<PlatformId, () => PlatformAdapter>();
  private readonly instances = new Map<PlatformId, PlatformAdapter>();

  register(descriptor: PlatformDescriptor, factory?: () => PlatformAdapter): this {
    const derived = operationsForCapabilities(descriptor.capabilities);
    for (const op of descriptor.operations) {
      if (!derived.includes(op)) {
        throw new Error(`Platform "${descriptor.id}" lists operation "${op}" that its capabilities do not support.`);
      }
    }
    this.descriptors.set(descriptor.id, descriptor);
    if (factory) this.factories.set(descriptor.id, factory);
    return this;
  }

  list(): PlatformDescriptor[] {
    return [...this.descriptors.values()];
  }

  get(id: PlatformId): PlatformDescriptor {
    const d = this.descriptors.get(id);
    if (!d) throw new Error(`Unknown platform "${id}".`);
    return d;
  }

  has(id: PlatformId): boolean {
    return this.descriptors.has(id);
  }

  adapter(id: PlatformId): PlatformAdapter {
    let a = this.instances.get(id);
    if (!a) {
      const f = this.factories.get(id);
      if (!f) throw new Error(`No adapter available for platform "${id}" in this context.`);
      a = f();
      this.instances.set(id, a);
    }
    return a;
  }

  supports(id: PlatformId, op: OperationKind): boolean {
    return this.descriptors.get(id)?.operations.includes(op) ?? false;
  }

  /** Human-readable capability matrix (used in docs and the About dialog). */
  matrix(): { platform: string; capabilities: Record<keyof PlatformCapabilities, CapabilityStatus> }[] {
    return this.list().map((d) => ({ platform: d.name, capabilities: { ...d.capabilities } }));
  }
}
