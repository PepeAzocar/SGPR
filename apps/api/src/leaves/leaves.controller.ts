import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { LeavesService } from './leaves.service.js';
import { CreateLeafDto } from './dto/create-leaf.dto.js';
import { UpdateLeafDto } from './dto/update-leaf.dto.js';
import { ReviewLeaveDto } from './dto/review-leave.dto.js';
import { Permissions } from '../common/decorators/permissions.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt.strategy.js';

@Controller('leaves')
export class LeavesController {
  constructor(private readonly leavesService: LeavesService) {}
  @Post() @Permissions('people.manage') create(@Body() dto: CreateLeafDto) { return this.leavesService.create(dto); }
  @Get() @Permissions('people.view') findAll() { return this.leavesService.findAll(); }
  @Get('team/requests') @Permissions('requests.team.review') team(@CurrentUser() user: AuthenticatedUser) { return this.leavesService.findTeamRequests(user); }
  @Get(':id/history') @Permissions('people.view') history(@Param('id') id: string) { return this.leavesService.reviewHistory(id); }
  @Get(':id') @Permissions('people.view') findOne(@Param('id') id: string) { return this.leavesService.findOne(id); }
  @Patch(':id/manager-review') @Permissions('requests.team.review') managerReview(@Param('id') id: string, @Body() dto: ReviewLeaveDto, @CurrentUser() user: AuthenticatedUser) { return this.leavesService.managerReview(id, dto.status, user, dto.comment); }
  @Patch(':id/review') @Permissions('requests.review') review(@Param('id') id: string, @Body() dto: ReviewLeaveDto, @CurrentUser() user: AuthenticatedUser) { return this.leavesService.review(id, dto.status, user, dto.comment); }
  @Patch(':id') @Permissions('people.manage') update(@Param('id') id: string, @Body() dto: UpdateLeafDto) { return this.leavesService.update(id, dto); }
  @Delete(':id') @Permissions('people.manage') remove(@Param('id') id: string) { return this.leavesService.remove(id); }
}
