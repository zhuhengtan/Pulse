import type { UpdateStatus } from '../../src/Updates.js'

export function testUpdatePlan(changes: Partial<NonNullable<UpdateStatus['plan']>> = {}): NonNullable<UpdateStatus['plan']> {
  return {
    enabled: true,
    trusted: true,
    revision: 'fixture-revision',
    automatic: [],
    manual: [],
    blocked: {},
    staged: [],
    previous: [],
    applyBlocked: [],
    rollbackBlocked: [],
    ...changes,
  }
}
