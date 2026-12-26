import { Injectable, ConflictException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import slugify from 'slugify';
import { PrismaService } from '../../../prisma/prisma.service';
import { UserService } from '../../user/user.service';
import { TokenService } from './token.service';
import { EmailVerificationService } from './email-verification.service';
import { RegisterDto } from '../dto/register.dto';
import { BCRYPT_SALT_ROUNDS } from '../constants/auth.constants';

const MAX_SLUG_CONFLICT_RETRIES = 5;

function getUniqueConstraintTarget(error: unknown): string[] {
  if (!error || typeof error !== 'object') return [];
  const candidate = error as { code?: unknown; meta?: { target?: unknown } };
  if (candidate.code !== 'P2002') return [];
  const target = candidate.meta?.target;
  if (Array.isArray(target)) return target.map(String);
  if (typeof target === 'string') return [target];
  return [];
}

@Injectable()
export class RegisterService {
  constructor(
    private readonly userService: UserService,
    private readonly prisma: PrismaService,
    private readonly tokenService: TokenService,
    private readonly emailVerificationService: EmailVerificationService,
  ) {}

  async register(dto: RegisterDto) {
    const normalizedEmail = dto.email.toLowerCase();
    const existingUser = await this.userService.findByEmail(normalizedEmail);
    if (existingUser) throw new ConflictException('Email already registered');

    const baseSlug =
      slugify(dto.tenantName, {
        lower: true,
        strict: true,
      }) || 'negocio';

    let slug = baseSlug;
    let counter = 1;

    while (await this.prisma.tenant.findUnique({ where: { slug } })) {
      slug = `${baseSlug}-${counter++}`;
    }

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_SALT_ROUNDS);

    let tenant!: { id: string; name: string; slug: string };
    let user!: {
      id: string;
      name: string;
      email: string;
      tenantId: string | null;
      emailVerified: boolean;
      role: any;
    };

    for (let attempt = 0; attempt <= MAX_SLUG_CONFLICT_RETRIES; attempt++) {
      try {
        const created = await this.prisma.$transaction(async (tx) => {
          // SAAS BILLING HOOK:
          // This is the place to attach a new tenant to a paid plan, trial period,
          // or initial billing setup when subscription payments are implemented.
          // Upsert del plan "free" para evitar colisiones P2002 bajo registros concurrentes.
          const freePlan = await tx.plan.upsert({
            where: { slug: 'free' },
            update: {},
            create: {
              name: 'Free Plan',
              slug: 'free',
              price: 0,
            },
          });

          const createdTenant = await tx.tenant.create({
            data: {
              name: dto.tenantName,
              slug,
              subscription: {
                create: {
                  planId: freePlan.id,
                  status: 'ACTIVE',
                },
              },
            },
          });

          const createdUser = await tx.user.create({
            data: {
              name: dto.name,
              email: normalizedEmail,
              password: passwordHash,
              tenantId: createdTenant.id,
              active: true,
              emailVerified: false,
            },
          });

          return { tenant: createdTenant, user: createdUser };
        });

        tenant = created.tenant;
        user = created.user;
        break;
      } catch (error) {
        const targets = getUniqueConstraintTarget(error);
        if (targets.some((t) => t.toLowerCase().includes('email'))) {
          throw new ConflictException('Email already registered');
        }
        if (
          targets.some((t) => t.toLowerCase().includes('slug')) &&
          attempt < MAX_SLUG_CONFLICT_RETRIES
        ) {
          const suffix =
            attempt < 2 ? String(counter++) : randomBytes(3).toString('hex');
          slug = `${baseSlug}-${suffix}`;
          continue;
        }
        throw error;
      }
    }

    await this.emailVerificationService.sendVerificationEmail(user.id);

    const refreshToken = await this.tokenService.issueRefreshToken(user.id);
    const accessToken = this.tokenService.signAccessToken(user as any, refreshToken);

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        tenantId: user.tenantId,
        tenantName: tenant.name,
        emailVerified: user.emailVerified,
        role: user.role,
      },
    };
  }
}
