import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { HealthService, type ReadinessReport } from './health.service';

/** Rotas abertas (spec/03). No G5 recebem `@Public()` (spec/05). */
@Controller('health')
export class HealthController {
  constructor(@Inject(HealthService) private readonly health: HealthService) {}

  /** Liveness: só o processo; não toca dependências. */
  @Get('liveness')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness: PostgreSQL + SQS; 503 com o mesmo relatório se qualquer um estiver inacessível. */
  @Get('ready')
  async ready(): Promise<ReadinessReport> {
    const report = await this.health.readiness();
    if (report.status !== 'ok') throw new ServiceUnavailableException(report);
    return report;
  }
}
