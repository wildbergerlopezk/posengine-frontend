import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] as string);
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly config: ConfigService) {
    const host = this.config.get<string>('SMTP_HOST');
    const user = this.config.get<string>('SMTP_USER');
    const pass = this.config.get<string>('SMTP_PASS');

    if (host && user && pass) {
      const port = Number(this.config.get<string | number>('SMTP_PORT')) || 587;
      const secureRaw = this.config.get<string>('SMTP_SECURE');
      const secure =
        secureRaw !== undefined && secureRaw !== ''
          ? secureRaw === 'true' || secureRaw === '1'
          : port === 465;

      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: { user, pass },
      });
    } else {
      this.logger.warn('SMTP no configurado — los correos salientes están deshabilitados');
    }
  }

  private shouldLogDevLinks(): boolean {
    const nodeEnv = this.config.get<string>('NODE_ENV') ?? process.env.NODE_ENV;
    return nodeEnv === 'development' || nodeEnv === 'test';
  }

  async sendPasswordReset(email: string, rawToken: string, tenantName?: string | null) {
    const frontendUrl = this.config.get<string>('FRONTEND_URL');
    const resetLink = `${frontendUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

    if (!this.transporter) {
      if (this.shouldLogDevLinks()) {
        this.logger.log(
          `[DEV] Reset link para ${email}${tenantName ? ` (tenant: ${tenantName})` : ''}: ${resetLink}`,
        );
      } else {
        this.logger.warn('SMTP no configurado — no se pudo enviar el correo de recuperación de contraseña.');
      }
      return;
    }

    const safeTenant = tenantName ? escapeHtml(tenantName) : null;
    const safeLink = escapeHtml(resetLink);

    await this.transporter.sendMail({
      from: this.config.get<string>('MAIL_FROM'),
      to: email,
      subject: 'Recuperación de contraseña — PosEngine',
      html: `
        <p>Hola,</p>
        <p>Recibimos una solicitud para restablecer tu contraseña${
          safeTenant ? ` en <strong>${safeTenant}</strong>` : ''
        }.</p>
        <p><a href="${safeLink}">Hacer clic aquí para restablecer tu contraseña</a></p>
        <p>Este enlace expira en 30 minutos. Si no solicitaste esto, ignorá este correo.</p>
      `,
    });
  }

  async sendVerificationEmail(email: string, rawToken: string, tenantName?: string | null) {
    const frontendUrl = this.config.get<string>('FRONTEND_URL');
    const verificationLink = `${frontendUrl}/auth/verify-email?token=${encodeURIComponent(rawToken)}`;

    if (!this.transporter) {
      if (this.shouldLogDevLinks()) {
        this.logger.log(
          `[DEV] Verification link para ${email}${tenantName ? ` (tenant: ${tenantName})` : ''}: ${verificationLink}`,
        );
      } else {
        this.logger.warn('SMTP no configurado — no se pudo enviar el correo de verificación.');
      }
      return;
    }

    const safeTenant = tenantName ? escapeHtml(tenantName) : null;
    const safeLink = escapeHtml(verificationLink);

    await this.transporter.sendMail({
      from: this.config.get<string>('MAIL_FROM'),
      to: email,
      subject: 'Verifica tu correo — PosEngine',
      html: `
        <p>Hola,</p>
        <p>Gracias por registrarte${safeTenant ? ` en <strong>${safeTenant}</strong>` : ''}.</p>
        <p><a href="${safeLink}">Confirma tu cuenta aquí</a></p>
        <p>Este enlace expira en 24 horas.</p>
      `,
    });
  }

  async sendErrorAlert(subject: string, htmlContent: string) {
    const safeSubject = subject.replace(/[\r\n]+/g, ' ');
    const recipients = this.config.get<string>('ERROR_ALERT_RECIPIENTS')
      ?.split(',').map((email) => email.trim()).filter(Boolean);
    if (!this.transporter || !recipients?.length) {
      this.logger.warn(`Alerta de error no enviada: ${safeSubject}`);
      return;
    }
    try {
      await this.transporter.sendMail({
        from: this.config.get<string>('MAIL_FROM'),
        to: recipients,
        subject: `[Error PosEngine] ${safeSubject}`,
        html: htmlContent,
      });
    } catch (error) {
      this.logger.error('No se pudo enviar la alerta de error.', error);
    }
  }
}
