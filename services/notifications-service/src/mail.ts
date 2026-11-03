import nodemailer from 'nodemailer';
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  messageId?: string;
}
export interface MailTransport {
  send(message: MailMessage): Promise<void>;
}
export function createMailTransport(env: NodeJS.ProcessEnv = process.env): MailTransport {
  const mode = env.EMAIL_TRANSPORT ?? 'mailhog';
  const from = env.EMAIL_FROM ?? 'noreply@nutriplan.local';
  if (mode === 'noop') return { async send() {} };
  if (mode !== 'mailhog' && mode !== 'sendgrid') throw new Error('Invalid EMAIL_TRANSPORT');
  if (mode === 'sendgrid' && !env.SENDGRID_API_KEY)
    throw new Error('SENDGRID_API_KEY is required for sendgrid');
  const transport = nodemailer.createTransport(
    mode === 'mailhog'
      ? {
          host: env.SMTP_HOST ?? 'mailhog',
          port: Number(env.SMTP_PORT ?? 1025),
          secure: false,
          connectionTimeout: 5000,
          socketTimeout: 10000,
        }
      : {
          host: 'smtp.sendgrid.net',
          port: 587,
          secure: false,
          requireTLS: true,
          auth: { user: 'apikey', pass: env.SENDGRID_API_KEY },
          connectionTimeout: 5000,
          socketTimeout: 10000,
        },
  );
  return {
    async send(message) {
      await transport.sendMail({ from, ...message });
    },
  };
}
