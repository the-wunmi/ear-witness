import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../common/admin.guard';
import { BoxIntakeService, type ScanResult } from './box-intake.service';

@Controller('api/box')
export class BoxController {
  constructor(private readonly intake: BoxIntakeService) {}

  /**
   * Unauthenticated nudge, for a Box webhook or anything else that wants to wake the Sprite: the
   * body is ignored and the only effect is a debounced rescan of the inbox folder.
   */
  @Post('hook')
  @HttpCode(202)
  hook(): { accepted: true } {
    this.intake.hook();
    return { accepted: true };
  }

  /** Scans the inbox now and reports what it did. */
  @Post('scan')
  @UseGuards(AdminGuard)
  scan(): Promise<ScanResult> {
    return this.intake.scan();
  }
}
