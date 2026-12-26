import { Module } from '@nestjs/common';
import { CashSessionService } from './cash-session.service';
import { CashSessionController } from './cash-session.controller';
import { CashSessionTotalsService } from './cash-session-totals.service';
import { CashReconciliationService } from './cash-reconciliation.service';

@Module({
  controllers: [CashSessionController],
  providers: [CashSessionService, CashSessionTotalsService, CashReconciliationService],
  exports: [CashSessionService, CashSessionTotalsService, CashReconciliationService],
})
export class CashSessionModule {}
