import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { HttpResponse } from '../../../http/http-types';
import { Public } from '../../auth/http/auth.decorators';
import { WagerMetrics } from './wager-metrics';

/** `GET /metrics` aberto (spec/03, spec/05), formato texto do Prometheus. Por instância; quem agrega é o Prometheus. */
@Controller('metrics')
@Public()
export class MetricsController {
  constructor(@Inject(WagerMetrics) private readonly metrics: WagerMetrics) {}

  @Get()
  async scrape(@Res() res: HttpResponse): Promise<void> {
    const body = await this.metrics.render();
    res.setHeader('Content-Type', this.metrics.contentType);
    res.status(200).send(body);
  }
}
