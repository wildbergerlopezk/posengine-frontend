import { NestFactory } from '@nestjs/core'
import { AppModule } from './app.module'
import { ValidationPipe } from '@nestjs/common'
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger'
import { NestExpressApplication } from '@nestjs/platform-express'
import { join } from 'path'
import { writeFileSync } from 'fs'
import { config as loadEnvironment } from 'dotenv'
import { AllExceptionsFilter } from './common/filters/http-exception.filter'
import {
  APP_CORS_ALLOWED_HEADERS,
  evaluateCorsOrigin,
  validateCorsConfiguration,
} from './common/utils/cors-origin.util'
import { installSupervisorShutdown } from './common/utils/supervisor-shutdown.util'
import { Prisma } from './generated/prisma/client'

// Forzar a que los Decimal de Prisma se serialicen como números en JSON
;(Prisma.Decimal.prototype as any).toJSON = function () {
  return this.toNumber()
}

async function bootstrap() {
  loadEnvironment({ path: join(process.cwd(), '.env') })

  const app = await NestFactory.create<NestExpressApplication>(AppModule)
  const isProd = process.env.NODE_ENV === 'production'
  const isDesktop = process.env.POSENGINE_DESKTOP_INSTALLATION === '1'
  const exportSwagger = process.env.EXPORT_SWAGGER === 'true'

  app.enableShutdownHooks()

  const corsOriginEnv = (
    process.env.CORS_ORIGIN ?? (isProd ? '' : 'http://localhost:3000')
  ).trim()

  validateCorsConfiguration({ isProd, corsOriginEnv })

  app.enableCors({
    origin: (origin, callback) => {
      const decision = evaluateCorsOrigin({ origin, isProd, corsOriginEnv })
      if (decision.allowed) {
        return callback(null, true)
      }
      return callback(new Error(decision.reason))
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [...APP_CORS_ALLOWED_HEADERS],
  })

  app.useStaticAssets(
    process.env.POSENGINE_UPLOADS_DIR || join(__dirname, '..', 'uploads'),
    {
      prefix: '/uploads/',
    },
  )

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  )

  app.useGlobalFilters(new AllExceptionsFilter())

  if (!isProd || exportSwagger) {
    const config = new DocumentBuilder()
      .setTitle('PosEngine API')
      .setDescription('Documentación de la API')
      .setVersion('1.0')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          in: 'header',
          name: 'Authorization',
        },
        'access-token',
      )
      .build()

    const document = SwaggerModule.createDocument(app, config)

    if (exportSwagger) {
      writeFileSync(
        join(process.cwd(), 'swagger-spec.json'),
        JSON.stringify(document, null, 2),
      )
      console.log('Swagger spec exported successfully to swagger-spec.json')
      await app.close()
      process.exit(0)
    }

    SwaggerModule.setup('api', app, document)
  }

  const port = Number(process.env.PORT) || (isDesktop ? 3005 : 3006)
  const host =
    process.env.HOST?.trim() || (isDesktop ? '127.0.0.1' : '0.0.0.0')
  await app.listen(port, host)

  if (process.env.POSENGINE_SUPERVISED === '1') {
    installSupervisorShutdown(app, process.stdin)
  }

  console.log(`Backend corriendo en: http://${host}:${port}`)
  if (!isProd) {
    console.log(`Uploads: http://localhost:${port}/uploads`)
    console.log(`Swagger: http://localhost:${port}/api`)
  }
}

bootstrap()
