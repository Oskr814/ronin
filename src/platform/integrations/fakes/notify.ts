import type { Actor, ExternalRef, IdempotencyKey, IdentityRef } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { Notification, NotifyCapabilities, NotifyIntegration } from '../contract/notify.js';
import { Failures, FakeClock, fakeActor, type Clock, type FakeOptions } from './common.js';

// An in-memory notifier that keeps the notify role's contract (#501, §10):
// what it sent stays in `world.sent()`.

export type FakeNotifyOptions = FakeOptions<NotifyCapabilities>;

export interface SentNotification {
  ref: ExternalRef;
  to: IdentityRef;
  message: Notification;
  at: Date;
}

export class FakeNotify implements NotifyIntegration {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<NotifyCapabilities>;
  readonly failures = new Failures();
  readonly world: FakeNotifyWorld;

  /** @internal */ readonly sent: (SentNotification & { key: IdempotencyKey })[] = [];
  private readonly clock: Clock;

  constructor(opts: FakeNotifyOptions = {}) {
    this.connectionId = opts.connectionId ?? 'conn-notify';
    this.clock = opts.clock ?? new FakeClock();
    this.capabilities = { actions: true, ...opts.capabilities };
    this.actor = fakeActor(opts.actor, { id: 'ronin@example.com' });
    this.world = new FakeNotifyWorld(this);
  }

  async send(to: IdentityRef, message: Notification, key: IdempotencyKey): Promise<ExternalRef> {
    this.failures.check('send');

    const existing = this.sent.find((s) => s.key === key);
    if (existing) return existing.ref;

    if (message.actions?.length && !this.capabilities.actions) throw new IntegrationError('unsupported', 'este aviso no tiene acciones rápidas');

    const ref: ExternalRef = { connectionId: this.connectionId, kind: 'notification', id: String(this.sent.length + 1) };
    this.sent.push({ ref, to, message, at: this.clock.now(), key });

    return ref;
  }
}

export class FakeNotifyWorld {
  constructor(private readonly fake: FakeNotify) {}

  sent(to?: IdentityRef): SentNotification[] {
    return this.fake.sent.filter((s) => !to || s.to.id === to.id).map(({ ref, to, message, at }) => ({ ref, to, message, at }));
  }
}
