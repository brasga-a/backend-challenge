import { Global, Module } from '@nestjs/common';
import { SystemClock, UuidV7Generator } from './system';

export const ID_GENERATOR = Symbol('ID_GENERATOR');
export const CLOCK = Symbol('CLOCK');

@Global()
@Module({
  providers: [
    { provide: ID_GENERATOR, useClass: UuidV7Generator },
    { provide: CLOCK, useClass: SystemClock },
  ],
  exports: [ID_GENERATOR, CLOCK],
})
export class SystemModule {}
