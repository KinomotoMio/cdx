import test from 'node:test';
import assert from 'node:assert/strict';
import { agyWindows, claudeWindows, codexWindows } from '../lib/quota.mjs';

test('reads each agent\'s own way of stating what is left', () => {
  const week = { usedPercent: 26, windowDurationMins: 10080, resetsAt: 1798322914 };
  assert.deepEqual(codexWindows({ rateLimits: { primary: week, secondary: null } }), [{ name: 'week', leftPercent: 74, resetsAt: '2026-12-26T22:08:34.000Z' }]);
  assert.deepEqual(codexWindows({ rateLimitsByLimitId: { codex: { primary: { ...week, windowDurationMins: 300 } }, x: { limitName: 'Spark', primary: week } } }).map((w) => w.name), ['5 hours', 'Spark, week']);
  assert.deepEqual(claudeWindows('You are using your subscription\n\nCurrent session: 3% used · 43m of 5h · resets Dec 22 at 2:20am (America/New_York)\nCurrent week (Fable): 22% used\n\n  91%  Start fresh'), [
    { name: 'session', leftPercent: 97, resetsAt: 'Dec 22 at 2:20am (America/New_York)' }, { name: 'week (Fable)', leftPercent: 78, resetsAt: null }]);
  assert.deepEqual(agyWindows('Gemini Models\tWeekly Limit Remaining\t14%\t2026-12-27T04:11:38Z\nnote'), [{ name: 'Gemini Models, weekly', leftPercent: 14, resetsAt: '2026-12-27T04:11:38Z' }]);
});
