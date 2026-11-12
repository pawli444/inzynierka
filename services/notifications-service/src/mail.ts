import nodemailer from 'nodemailer';
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  messageId?: string;
}
export interface MailTransport {
  readonly mode?: 'mailhog' | 'sendgrid' | 'noop';
  send(message: MailMessage): Promise<{ providerId: string | null; skipped?: boolean } | void>;
}

abstract class SmtpMailTransport implements MailTransport {
  abstract readonly mode: 'mailhog' | 'sendgrid';
  constructor(
    private readonly smtp: ReturnType<typeof nodemailer.createTransport>,
    private readonly from: string,
  ) {}
  async send(message: MailMessage) {
    const info = await this.smtp.sendMail({ from: this.from, ...message });
    if (!info.accepted?.length || info.rejected?.length) throw new Error('Recipient rejected');
    // SMTP queue acknowledgement, falling back to the RFC Message-ID.
    return { providerId: info.response || info.messageId };
  }
}

export class SmtpTransport extends SmtpMailTransport {
  readonly mode = 'mailhog' as const;
  constructor(env: NodeJS.ProcessEnv) {
    const port = Number(env.SMTP_PORT ?? 1025);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SMTP_PORT');
    super(
      nodemailer.createTransport({
        host: env.SMTP_HOST ?? 'mailhog',
        port,
        secure: false,
        connectionTimeout: 5000,
        socketTimeout: 10000,
      }),
      env.EMAIL_FROM ?? 'noreply@nutriplan.local',
    );
  }
}

export class SendGridTransport extends SmtpMailTransport {
  readonly mode = 'sendgrid' as const;
  constructor(env: NodeJS.ProcessEnv) {
    if (!env.SENDGRID_API_KEY) throw new Error('SENDGRID_API_KEY is required for sendgrid');
    if (!env.EMAIL_FROM) throw new Error('EMAIL_FROM is required for sendgrid');
    super(
      nodemailer.createTransport({
        host: 'smtp.sendgrid.net',
        port: 587,
        secure: false,
        requireTLS: true,
        auth: { user: 'apikey', pass: env.SENDGRID_API_KEY },
        connectionTimeout: 5000,
        socketTimeout: 10000,
      }),
      env.EMAIL_FROM,
    );
  }
}

export class NoopTransport implements MailTransport {
  readonly mode = 'noop' as const;
  async send() {
    return { providerId: null, skipped: true };
  }
}

export function createMailTransport(env: NodeJS.ProcessEnv = process.env): MailTransport {
  switch (env.EMAIL_TRANSPORT ?? 'mailhog') {
    case 'mailhog':
      return new SmtpTransport(env);
    case 'sendgrid':
      return new SendGridTransport(env);
    case 'noop':
      return new NoopTransport();
    default:
      throw new Error('Invalid EMAIL_TRANSPORT');
  }
}
