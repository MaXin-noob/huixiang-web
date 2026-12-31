import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createReport,
  monitor,
  verifyReport,
} from '../../tools/voice-e2e/report/index.mjs';

function makeRunDir(t, prefix = 'huixiang-report-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function putFile(dir, relativePath, content) {
  const fullPath = path.join(dir, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
  return fullPath;
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function metadata(runId, extra = {}) {
  return {
    runId,
    scenario: 'basic',
    host: 'ts6.xinmouren.cn',
    port: 9987,
    commit: 'abc1234',
    dirty: false,
    ...extra,
  };
}

test('createReport 校验目录、元数据和旧结果保护', (t) => {
  const runDir = makeRunDir(t);
  const filePath = putFile(runDir, 'not-a-dir.txt', 'x');

  assert.throws(
    () => createReport('relative-run', metadata('relative')),
    /绝对路径/,
  );
  assert.throws(
    () => createReport(path.join(runDir, 'missing'), metadata('missing')),
    /不存在或无法访问/,
  );
  assert.throws(
    () => createReport(filePath, metadata('not-dir')),
    /必须是目录/,
  );
  assert.throws(
    () => createReport(runDir, null),
    /metadata 必须是对象/,
  );
  assert.throws(
    () => createReport(runDir, metadata('   ')),
    /runId 必须是非空字符串/,
  );

  const report = createReport(runDir, metadata('no-overwrite'));
  report.finish();
  assert.throws(
    () => createReport(runDir, metadata('no-overwrite-again')),
    /拒绝覆盖/,
  );
});

test('event 写入 JSONL 并脱敏嵌套敏感信息', (t) => {
  const runDir = makeRunDir(t);
  const report = createReport(
    runDir,
    metadata('privacy-run', {
      apiKey: 'meta-api-secret',
      deviceId: 'meta-device-id',
      nested: { password: 'meta-password', safe: 'kept' },
    }),
  );
  const circular = { name: 'loop' };
  circular.self = circular;

  report.event({
    atMs: 1,
    token: 'token-secret',
    deviceId: 'device-full-id',
    nested: { password: 'nested-secret', ok: 'visible' },
    message:
      'Authorization: Bearer bearer-secret and https://alice:url-secret@host.test/a?token=query-secret&ok=1',
    note: new Error('failed under C:\\Users\\Alice\\profile.txt'),
    big: 123n,
    binary: Buffer.from([1, 2, 3, 4]),
    circular,
  });

  const eventsText = fs.readFileSync(
    path.join(runDir, 'events.jsonl'),
    'utf8',
  );
  const lines = eventsText.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  const event = JSON.parse(lines[0]);

  assert.equal(event.token, '[REDACTED]');
  assert.equal(event.deviceId, '[REDACTED]');
  assert.equal(event.nested.password, '[REDACTED]');
  assert.equal(event.nested.ok, 'visible');
  assert.equal(event.big, '123');
  assert.equal(event.binary, '[Binary 4 bytes]');
  assert.equal(event.circular.self, '[Circular]');
  assert.match(event.message, /Bearer \[REDACTED\]/);
  assert.match(event.message, /https:\/\/\[REDACTED\]@host\.test/);
  assert.match(event.message, /token=\[REDACTED\]/);
  assert.equal(event.note.message, 'failed under C:\\Users\\[REDACTED]\\profile.txt');

  assert.doesNotMatch(
    eventsText,
    /token-secret|device-full-id|nested-secret|bearer-secret|url-secret|query-secret|Alice/,
  );

  const summary = report.finish();
  const summaryText = fs.readFileSync(
    path.join(runDir, 'summary.json'),
    'utf8',
  );
  assert.equal(summary.apiKey, '[REDACTED]');
  assert.equal(summary.deviceId, '[REDACTED]');
  assert.equal(summary.nested.password, '[REDACTED]');
  assert.equal(summary.nested.safe, 'kept');
  assert.doesNotMatch(summaryText, /meta-api-secret|meta-device-id|meta-password/);
});

test('metric 写入 CSV、扩展列并保留已有行', (t) => {
  const runDir = makeRunDir(t);
  const report = createReport(runDir, metadata('metrics-run'));

  report.metric({
    atMs: 1,
    direction: 'A->B',
    note: 'a,b',
    token: 'topsecret',
  });
  report.metric({
    atMs: 2,
    cpuPercent: 1.25,
    detail: { x: 'y,z' },
    password: 'hidden-pass',
  });

  const metricsPath = path.join(runDir, 'metrics.csv');
  const beforeInvalid = fs.readFileSync(metricsPath, 'utf8');
  assert.throws(() => report.metric({}), /非空对象/);
  assert.equal(fs.readFileSync(metricsPath, 'utf8'), beforeInvalid);

  const lines = beforeInvalid.trimEnd().split('\n');
  assert.equal(
    lines[0],
    'atMs,direction,note,token,cpuPercent,detail,password',
  );
  assert.equal(lines[1], '1,A->B,"a,b",[REDACTED],,,');
  assert.equal(
    lines[2],
    '2,,,,1.25,"{""x"":""y,z""}",[REDACTED]',
  );
  assert.doesNotMatch(beforeInvalid, /topsecret|hidden-pass/);

  const summary = report.finish();
  assert.equal(summary.metrics.count, 2);
  assert.deepEqual(summary.metrics.columns, [
    'atMs',
    'direction',
    'note',
    'token',
    'cpuPercent',
    'detail',
    'password',
  ]);
});

test('必需证据缺失、为空、越界或非文件时通过项降为未验证', (t) => {
  const runDir = makeRunDir(t);
  const outsideDir = makeRunDir(t, 'huixiang-report-outside-');
  const validContent = Buffer.from('valid-evidence');
  putFile(runDir, 'audio/valid.bin', validContent);
  putFile(runDir, 'audio/empty.bin', '');
  fs.mkdirSync(path.join(runDir, 'audio/directory'), { recursive: true });
  const outsideFile = putFile(outsideDir, 'outside.txt', 'outside');

  const report = createReport(runDir, metadata('evidence-run'));
  report.result({
    id: 'S01',
    status: 'pass',
    reason: '有效证据',
    evidence: ['audio/valid.bin'],
  });
  report.result({
    id: 'S02',
    status: 'pass',
    reason: '缺失证据',
    evidence: ['audio/missing.bin'],
  });
  report.result({
    id: 'S03',
    status: 'pass',
    reason: '没有证据',
    evidence: [],
  });
  report.result({
    id: 'S04',
    status: 'pass',
    reason: '空文件',
    evidence: ['audio/empty.bin'],
  });
  report.result({
    id: 'S05',
    status: 'pass',
    reason: '相对越界',
    evidence: ['../outside.txt'],
  });
  report.result({
    id: 'S06',
    status: 'pass',
    reason: '绝对路径越界',
    evidence: [outsideFile],
  });
  report.result({
    id: 'S07',
    status: 'pass',
    reason: '目录不是证据文件',
    evidence: ['audio/directory'],
  });
  report.result({
    id: 'S08',
    status: 'skipped',
    reason: '未选择',
    evidence: [],
  });
  report.result({
    id: 'S09',
    status: 'unverified',
    reason: '授权不足',
    evidence: [],
  });
  report.result({
    id: 'S10',
    status: 'pass',
    reason: '部分证据缺失',
    evidence: ['./audio/valid.bin', 'audio/missing-second.bin'],
  });

  const summary = report.finish();
  const byId = new Map(summary.results.map((result) => [result.id, result]));

  assert.equal(summary.status, 'unverified');
  assert.equal(summary.counts.pass, 1);
  assert.equal(summary.counts.skipped, 1);
  assert.equal(summary.counts.unverified, 8);

  assert.equal(byId.get('S01').status, 'pass');
  assert.equal(byId.get('S01').evidence[0].ok, true);
  assert.equal(byId.get('S01').evidence[0].bytes, validContent.length);
  assert.equal(byId.get('S01').evidence[0].sha256, sha256(validContent));

  assert.equal(byId.get('S02').status, 'unverified');
  assert.equal(byId.get('S02').requestedStatus, 'pass');
  assert.equal(byId.get('S02').evidence[0].code, 'missing');
  assert.match(byId.get('S02').reason, /文件缺失/);

  assert.equal(byId.get('S03').status, 'unverified');
  assert.deepEqual(byId.get('S03').evidence, []);
  assert.deepEqual(byId.get('S03').evidenceErrors, ['no_evidence']);

  assert.equal(byId.get('S04').evidence[0].code, 'empty');
  assert.equal(byId.get('S04').evidence[0].bytes, 0);

  assert.equal(byId.get('S05').evidence[0].code, 'outside');
  assert.equal(byId.get('S05').evidence[0].path, '[outside path omitted]');

  assert.equal(byId.get('S06').evidence[0].code, 'outside');
  assert.equal(
    byId.get('S06').evidence[0].path,
    '[absolute path omitted]',
  );

  assert.equal(byId.get('S07').evidence[0].code, 'not_file');
  assert.equal(byId.get('S08').status, 'skipped');
  assert.equal(byId.get('S09').status, 'unverified');
  assert.equal(byId.get('S10').status, 'unverified');
  assert.equal(byId.get('S10').evidence[0].ok, true);
  assert.equal(byId.get('S10').evidence[0].path, 'audio/valid.bin');
  assert.equal(byId.get('S10').evidence[1].code, 'missing');

  assert.equal(fs.statSync(path.join(runDir, 'events.jsonl')).size, 0);
  assert.equal(fs.statSync(path.join(runDir, 'metrics.csv')).size, 0);

  const reportText = fs.readFileSync(path.join(runDir, 'report.md'), 'utf8');
  assert.match(reportText, /必需证据校验未通过/);
  assert.match(reportText, /S02/);
  assert.match(reportText, /未验证/);
});

test('整体状态按失败、未验证、跳过优先级推导', (t) => {
  const emptyDir = makeRunDir(t);
  const emptySummary = createReport(
    emptyDir,
    metadata('empty-run'),
  ).finish();
  assert.equal(emptySummary.status, 'unverified');
  assert.equal(emptySummary.reason, '尚无结果记录');
  assert.equal(fs.statSync(path.join(emptyDir, 'events.jsonl')).size, 0);
  assert.equal(fs.statSync(path.join(emptyDir, 'metrics.csv')).size, 0);

  const skippedDir = makeRunDir(t);
  const skippedReport = createReport(
    skippedDir,
    metadata('skipped-run'),
  );
  skippedReport.result({
    id: 'S01',
    status: 'skipped',
    reason: '本轮未请求',
    evidence: [],
  });
  const skippedSummary = skippedReport.finish();
  assert.equal(skippedSummary.status, 'unverified');
  assert.equal(skippedSummary.reason, '没有已记录的有效通过项');

  const passDir = makeRunDir(t);
  putFile(passDir, 'proof.bin', 'proof');
  const passReport = createReport(passDir, metadata('pass-run'));
  passReport.result({
    id: 'S01',
    status: 'pass',
    reason: '通过',
    evidence: ['proof.bin'],
  });
  passReport.result({
    id: 'S02',
    status: 'skipped',
    reason: '未选择',
    evidence: [],
  });
  const passSummary = passReport.finish();
  assert.equal(passSummary.status, 'pass');
  assert.equal(passSummary.counts.pass, 1);
  assert.equal(passSummary.counts.skipped, 1);

  const failDir = makeRunDir(t);
  putFile(failDir, 'proof.bin', 'proof');
  const failReport = createReport(failDir, metadata('fail-run'));
  failReport.result({
    id: 'S01',
    status: 'pass',
    reason: '通过',
    evidence: ['proof.bin'],
  });
  failReport.result({
    id: 'S02',
    status: 'unverified',
    reason: '证据不足',
    evidence: [],
  });
  failReport.result({
    id: 'S03',
    status: 'fail',
    reason: '闭麦后仍收到新句',
    evidence: [],
  });
  const failSummary = failReport.finish();
  assert.equal(failSummary.status, 'fail');
  assert.equal(failSummary.counts.fail, 1);
});

test('result 校验输入、重复项后写覆盖且 finish 幂等', (t) => {
  const runDir = makeRunDir(t);
  const report = createReport(runDir, metadata('result-run'));

  assert.throws(
    () =>
      report.result({
        id: 'S1',
        status: 'pass',
        reason: '',
        evidence: [],
      }),
    /S01/,
  );
  assert.throws(
    () =>
      report.result({
        id: 'S01',
        status: 'ok',
        reason: '',
        evidence: [],
      }),
    /只能是/,
  );
  assert.throws(
    () =>
      report.result({
        id: 'S01',
        status: 'pass',
        reason: '',
        evidence: 'events.jsonl',
      }),
    /字符串数组/,
  );
  assert.throws(
    () =>
      report.result({
        id: 'S01',
        status: 'pass',
        reason: '',
        evidence: [1],
      }),
    /字符串数组/,
  );

  report.result({
    id: 'S01',
    status: 'pass',
    reason: '先写通过',
    evidence: [],
  });
  report.result({
    id: 'S01',
    status: 'fail',
    reason: '后写失败',
    evidence: [],
  });

  const first = report.finish();
  const second = report.finish();
  assert.strictEqual(first, second);
  assert.equal(first.results.length, 1);
  assert.equal(first.results[0].status, 'fail');
  assert.equal(first.results[0].reason, '后写失败');

  assert.throws(() => report.event({ ok: true }), /已结束/);
  assert.throws(() => report.metric({ ok: true }), /已结束/);
  assert.throws(
    () =>
      report.result({
        id: 'S02',
        status: 'skipped',
        reason: '',
        evidence: [],
      }),
    /已结束/,
  );
});

test('verifyReport 离线重算哈希且不修改原始证据', (t) => {
  const runDir = makeRunDir(t);
  const original = Buffer.from('0123456789abcdef');
  const evidencePath = putFile(runDir, 'audio/proof.bin', original);
  const report = createReport(runDir, metadata('verify-run'));
  report.result({
    id: 'S01',
    status: 'pass',
    reason: '对端收到新句',
    evidence: ['audio/proof.bin'],
  });
  const summary = report.finish();
  assert.equal(summary.status, 'pass');

  const summaryPath = path.join(runDir, 'summary.json');
  const summaryBefore = fs.readFileSync(summaryPath);
  const validCheck = verifyReport(runDir);
  assert.equal(validCheck.integrityOk, true);
  assert.equal(validCheck.status, 'pass');
  assert.equal(validCheck.recordedStatus, 'pass');
  assert.equal(validCheck.results[0].evidence[0].sha256, sha256(original));
  assert.deepEqual(fs.readFileSync(summaryPath), summaryBefore);

  const tampered = Buffer.from('fedcba9876543210');
  fs.writeFileSync(evidencePath, tampered);
  const tamperedCheck = verifyReport(runDir);
  assert.equal(tamperedCheck.integrityOk, false);
  assert.equal(tamperedCheck.status, 'unverified');
  assert.equal(tamperedCheck.recordedStatus, 'pass');
  assert.equal(tamperedCheck.results[0].status, 'unverified');
  assert.equal(tamperedCheck.results[0].requestedStatus, 'pass');
  assert.ok(
    tamperedCheck.problems.some((problem) => problem.code === 'hash_mismatch'),
  );
  assert.deepEqual(fs.readFileSync(evidencePath), tampered);
  assert.deepEqual(fs.readFileSync(summaryPath), summaryBefore);

  fs.unlinkSync(evidencePath);
  const missingCheck = verifyReport(runDir);
  assert.equal(missingCheck.integrityOk, false);
  assert.equal(missingCheck.status, 'unverified');
  assert.ok(
    missingCheck.problems.some((problem) => problem.code === 'missing'),
  );
  assert.deepEqual(fs.readFileSync(summaryPath), summaryBefore);
});

test('verifyReport 对缺失摘要返回未验证且不写文件', (t) => {
  const runDir = makeRunDir(t);
  const checked = verifyReport(runDir);
  assert.equal(checked.integrityOk, false);
  assert.equal(checked.status, 'unverified');
  assert.equal(checked.problems[0].code, 'summary_missing');
  assert.deepEqual(fs.readdirSync(runDir), []);
});

test('verifyReport 对原始缺失证据仍标记完整性失败', (t) => {
  const runDir = makeRunDir(t);
  const report = createReport(runDir, metadata('missing-evidence-run'));
  report.result({
    id: 'S01',
    status: 'pass',
    reason: '控制器声称通过',
    evidence: [],
  });
  assert.equal(report.finish().status, 'unverified');

  const checked = verifyReport(runDir);
  assert.equal(checked.integrityOk, false);
  assert.equal(checked.status, 'unverified');
  assert.ok(checked.problems.some((problem) => problem.code === 'no_evidence'));
});

test('异常输入不破坏已记录的事件、指标和部分报告', (t) => {
  const runDir = makeRunDir(t);
  const report = createReport(runDir, metadata('partial-run'));
  report.event({ atMs: 10, action: 'started' });
  report.metric({ atMs: 10, freeBytes: 123456 });
  report.result({
    id: 'S26',
    status: 'fail',
    reason: '用户取消，保留部分记录',
    evidence: [],
  });

  const eventsPath = path.join(runDir, 'events.jsonl');
  const metricsPath = path.join(runDir, 'metrics.csv');
  const eventsBefore = fs.readFileSync(eventsPath, 'utf8');
  const metricsBefore = fs.readFileSync(metricsPath, 'utf8');

  assert.throws(() => report.metric({}), /非空对象/);
  assert.throws(
    () =>
      report.result({
        id: 'bad',
        status: 'pass',
        reason: '',
        evidence: [],
      }),
    /S01/,
  );
  assert.equal(fs.readFileSync(eventsPath, 'utf8'), eventsBefore);
  assert.equal(fs.readFileSync(metricsPath, 'utf8'), metricsBefore);

  const summary = report.finish();
  assert.equal(summary.status, 'fail');
  assert.equal(summary.events.count, 1);
  assert.equal(summary.metrics.count, 1);
  assert.equal(summary.results[0].id, 'S26');
  assert.equal(summary.results[0].status, 'fail');
});

test('符号链接指向目录外时按越界拒绝', (t) => {
  const runDir = makeRunDir(t);
  const outsideDir = makeRunDir(t, 'huixiang-report-symlink-outside-');
  const outsideFile = putFile(outsideDir, 'outside.bin', 'secret-outside');
  const linkPath = path.join(runDir, 'escape.bin');

  try {
    fs.symlinkSync(outsideFile, linkPath, 'file');
  } catch (error) {
    t.diagnostic(`当前环境不允许创建符号链接，跳过越界链接用例：${error.code}`);
    return;
  }

  const report = createReport(runDir, metadata('symlink-run'));
  report.result({
    id: 'S01',
    status: 'pass',
    reason: '链接越界',
    evidence: ['escape.bin'],
  });
  const summary = report.finish();
  assert.equal(summary.status, 'unverified');
  assert.equal(summary.results[0].evidence[0].code, 'outside');
  assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'secret-outside');
});

test('monitor 返回磁盘、进程 CPU 和内存指标并说明归因局限', async (t) => {
  const runDir = makeRunDir(t);
  const sample = await monitor(runDir);

  assert.equal(typeof sample.freeBytes, 'number');
  assert.equal(Number.isFinite(sample.freeBytes), true);
  assert.ok(sample.freeBytes >= 0);
  assert.ok(sample.totalBytes > 0);
  assert.ok(sample.freeBytes <= sample.totalBytes);
  assert.equal(typeof sample.processCpuPercent, 'number');
  assert.equal(Number.isFinite(sample.processCpuPercent), true);
  assert.ok(sample.processCpuPercent >= 0);
  assert.ok(sample.processCpuUserMicros >= 0);
  assert.ok(sample.processCpuSystemMicros >= 0);
  assert.ok(sample.cpuCount >= 1);
  assert.ok(sample.rssBytes > 0);
  assert.ok(sample.heapUsedBytes > 0);
  assert.ok(sample.heapTotalBytes >= sample.heapUsedBytes);
  assert.ok(sample.systemTotalBytes > 0);
  assert.ok(sample.sampleWindowMs > 0);
  assert.match(sample.attribution, /不能归因到单个标签页/);
  assert.doesNotThrow(() => JSON.stringify(sample));

  await assert.rejects(monitor('relative-dir'), /绝对路径/);
});
