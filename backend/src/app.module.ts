import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { UserModule } from './modules/user/user.module';
import { AuthModule } from './modules/auth/auth.module';
import { ConfigModule } from '@nestjs/config';
import { CategoryModule } from './modules/category/category.module';
import { SubcategoryModule } from './modules/subcategory/subcategory.module';
import { ProductModule } from './modules/product/product.module';
import { UploadModule } from './modules/upload/upload.module';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'path';
import { SupplierModule } from './modules/supplier/supplier.module';
import { PurchaseModule } from './modules/purchase/purchase.module';
import { SaleModule } from './modules/sale/sale.module';
import { StockMovementModule } from './modules/stock-movement/stock-movement.module';
import { CustomerModule } from './modules/customer/customer.module';
import { CustomerPaymentModule } from './modules/customer-payment/customer-payment.module';
import { CashSessionModule } from './modules/cash-session/cash-session.module';
import { ThrottlerModule } from '@nestjs/throttler';
import { SubscriptionModule } from './modules/subscription/subscription.module';
import { CompanyModule } from './modules/company/company.module';
import { InternalReceiptModule } from './modules/internal-receipts/internal-receipt.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { ReportsModule } from './modules/reports/reports.module';
import { MailModule } from './common/mail/mail.module';
import { validateEnvironment } from './common/config/env.validation';
import { TokenCleanupService } from './common/maintenance/token-cleanup.service';
import { RequestContextMiddleware } from './common/request-context/request-context.middleware';
import { RequestContextInterceptor } from './common/request-context/request-context.interceptor';
import { AuthSessionCacheModule } from './common/auth/auth-session-cache.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
      validate: validateEnvironment,
    }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 120 }]),
    PrismaModule,
    AuthSessionCacheModule,
    UserModule,
    AuthModule,
    MailModule,
    SubscriptionModule,
    CompanyModule,
    CategoryModule,
    SubcategoryModule,
    ProductModule,
    UploadModule,
    PurchaseModule,
    ServeStaticModule.forRoot({
      rootPath: process.env.POSENGINE_UPLOADS_DIR || join(process.cwd(), 'uploads'),
      serveRoot: '/uploads',
      serveStaticOptions: {
        maxAge: '365d',
        immutable: true,
      },
    }),
    SupplierModule,
    SaleModule,
    StockMovementModule,
    CustomerModule,
    CustomerPaymentModule,
    CashSessionModule,
    InternalReceiptModule,
    DashboardModule,
    ReportsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    TokenCleanupService,
    {
      provide: APP_INTERCEPTOR,
      useClass: RequestContextInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
