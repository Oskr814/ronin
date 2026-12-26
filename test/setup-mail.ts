import { vi } from 'vitest';

// No test sends an email: with setup-env.ts's placeholders, one that got as far as
// sending one waited for Gmail to turn it away. One that looks at what is
// sent mocks nodemailer itself, over this. Apart from setup-env.ts, which
// processes outside Vitest load too.
vi.mock('nodemailer', () => ({
  default: {
    createTransport: () => ({
      sendMail: async () => {
        throw new Error('las pruebas no envían correos');
      },
    }),
  },
}));
