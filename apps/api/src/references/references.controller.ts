import { Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import type { ReferencesResponse } from '@ear-witness/contracts';
import { AdminGuard } from '../common/admin.guard';
import { ReferencesService } from './references.service';

@Controller('api/references')
export class ReferencesController {
  constructor(private readonly refs: ReferencesService) {}

  @Get()
  async list(): Promise<ReferencesResponse> {
    await this.refs.ready();
    return this.refs.response();
  }

  @Post('sync')
  @HttpCode(202)
  @UseGuards(AdminGuard)
  sync(): ReferencesResponse {
    this.refs.requestSync();
    return this.refs.response();
  }
}
