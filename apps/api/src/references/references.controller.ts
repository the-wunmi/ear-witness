import { Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  type ReferenceSeries,
  ReferenceSeriesQuery,
  type ReferencesResponse,
} from '@ear-witness/contracts';
import { AdminGuard } from '../common/admin.guard';
import { ZodPipe } from '../common/zod';
import { ReferencesService } from './references.service';

@Controller('api/references')
export class ReferencesController {
  constructor(private readonly refs: ReferencesService) {}

  @Get()
  async list(): Promise<ReferencesResponse> {
    await this.refs.ready();
    return this.refs.response();
  }

  @Get(':source/series')
  series(
    @Param('source') source: string,
    @Query(new ZodPipe(ReferenceSeriesQuery)) q: ReferenceSeriesQuery,
  ): Promise<ReferenceSeries> {
    return this.refs.series(source, q);
  }

  @Post('sync')
  @HttpCode(202)
  @UseGuards(AdminGuard)
  sync(): ReferencesResponse {
    this.refs.requestSync();
    return this.refs.response();
  }
}
