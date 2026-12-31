import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';

const SCHEMA_VERSION = 1;
const RESULT_ID_PATTERN = /^S\d{2}$/;
const VALID_STATUSES = new Set(['pass', 'fail', 'unverified', 'skipped']);
const REPORT_FILES = ['events.jsonl', 'metrics.csv', 'summary.json', 'report.md'];
const REDACTED = '[REDACTED]';
const HASH_CHUNK_BYTES = 1024 * 1024;
const CPU_SAMPLE_MS = 100;
const MAX_JSON_DEPTH = 32;

const SENSITIVE_KEY_PATTERN =
  /(?:password|passwd|passphrase|token|secret|cookie|authorization|credential|apikey|accesskey|privatekey|sessionkey|identitykey|deviceid|deviceidentifier|serverpassword)/i;
const SENSITIVE_EXACT_KEYS = new Set([
  'identity',
  'bearer',
  'jwt',
  'localstorage',
  'sessionstorage',
]);

const AUTHORIZATION_SCHEME_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const AUTHORIZATION_HEADER_PATTERN =
  /\b((?:Proxy-)?Authorization)\s*:\s*(?!\s*(?:Bearer|Basic)\b)[^,\r\n]+/gi;
const COOKIE_HEADER_PATTERN = /\b(Cookie|Set-Cookie)\s*:\s*[^,\r\n]+/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PREFIXED_KEY_PATTERN = /\bsk-[A-Za-z0-9_-]{12,}\b/g;
const SECRET_ASSIGNMENT_PATTERN =
  /((?:^|[?&\s;,])(?:access_?token|refresh_?token|id_?token|auth_?token|session_?token|api_?token|token|password|passwd|passphrase|secret_?key|secret|api_?key|authorization|cookie)=)[^&#\s;,"'}]+/gi;
const URL_CREDENTIAL_PATTERN = /(\bhttps?:\/\/)[^/\s@]+@/gi;
const WINDOWS_PROFILE_PATTERN = /\b([A-Za-z]:\\Users\\)[^\\\s]+/gi;
const POSIX_HOME_PATTERN = /(\/home\/)[^/\s]+/g;

const EVIDENCE_ERROR_LABELS = {
  missing: '文件缺失',
  empty: '文件为空',
  outside: '路径越界',
  not_file: '不是普通文件',
  unreadable: '无法读取',
  changed: '校验期间文件发生变化',
  hash_mismatch: 'SHA-256 不匹配',
  size_mismatch: '字节数不匹配',
  invalid_path: '路径无效',
  invalid_manifest: '证据清单无效',
  no_evidence: '缺少必需证据',
};

let tempFileSequence = 0;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function setOwn(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function isSensitiveKey(key) {
  const normalized = String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
  return (
    SENSITIVE_EXACT_KEYS.has(normalized) ||
    SENSITIVE_KEY_PATTERN.test(normalized)
  );
}

function redactString(value) {
  return String(value)
    .replace(AUTHORIZATION_SCHEME_PATTERN, `$1 ${REDACTED}`)
    .replace(AUTHORIZATION_HEADER_PATTERN, `$1: ${REDACTED}`)
    .replace(COOKIE_HEADER_PATTERN, `$1: ${REDACTED}`)
    .replace(JWT_PATTERN, REDACTED)
    .replace(PREFIXED_KEY_PATTERN, REDACTED)
    .replace(SECRET_ASSIGNMENT_PATTERN, `$1${REDACTED}`)
    .replace(URL_CREDENTIAL_PATTERN, `$1${REDACTED}@`)
    .replace(WINDOWS_PROFILE_PATTERN, `$1${REDACTED}`)
    .replace(POSIX_HOME_PATTERN, `$1${REDACTED}`);
}

function redactJson(value) {
  const active = new WeakSet();

  const walk = (current, depth) => {
    if (current === null || typeof current === 'string') {
      return current === null ? null : redactString(current);
    }

    if (typeof current === 'number' || typeof current === 'boolean') {
      return current;
    }

    if (typeof current === 'bigint') {
      return current.toString();
    }

    if (
      typeof current === 'undefined' ||
      typeof current === 'function' ||
      typeof current === 'symbol'
    ) {
      return null;
    }

    if (depth >= MAX_JSON_DEPTH) {
      return '[MaxDepth]';
    }

    if (current instanceof Date) {
      return Number.isNaN(current.getTime()) ? null : current.toISOString();
    }

    if (
      Buffer.isBuffer(current) ||
      current instanceof ArrayBuffer ||
      ArrayBuffer.isView(current)
    ) {
      return `[Binary ${current.byteLength} bytes]`;
    }

    if (active.has(current)) {
      return '[Circular]';
    }

    active.add(current);
    try {
      if (Array.isArray(current)) {
        return current.map((item) => walk(item, depth + 1));
      }

      if (current instanceof Error) {
        const output = {};
        setOwn(output, 'name', redactString(current.name || 'Error'));
        setOwn(output, 'message', redactString(current.message || ''));
        if (current.code !== undefined) {
          setOwn(output, 'code', walk(current.code, depth + 1));
        }
        for (const key of Object.keys(current)) {
          if (key === 'name' || key === 'message' || key === 'code') {
            continue;
          }
          setOwn(
            output,
            key,
            isSensitiveKey(key) ? REDACTED : walk(current[key], depth + 1),
          );
        }
        return output;
      }

      const output = {};
      for (const key of Object.keys(current)) {
        setOwn(
          output,
          key,
          isSensitiveKey(key) ? REDACTED : walk(current[key], depth + 1),
        );
      }
      return output;
    } finally {
      active.delete(current);
    }
  };

  return walk(value, 0);
}

function canonicalDirectory(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) {
    throw new TypeError('dir 必须是绝对路径');
  }

  let realDir;
  try {
    realDir = fs.realpathSync.native(dir);
  } catch (error) {
    throw new Error('dir 不存在或无法访问', { cause: error });
  }

  const stats = fs.statSync(realDir);
  if (!stats.isDirectory()) {
    throw new TypeError('dir 必须是目录');
  }
  return realDir;
}

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function isAbsoluteAnywhere(value) {
  return (
    path.isAbsolute(value) ||
    path.win32.isAbsolute(value) ||
    path.posix.isAbsolute(value)
  );
}

function classifyFsError(error) {
  if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
    return 'missing';
  }
  if (error && error.code === 'EISDIR') {
    return 'not_file';
  }
  return 'unreadable';
}

function hashFileSync(filePath) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  const fd = fs.openSync(filePath, 'r');
  try {
    while (true) {
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) {
        break;
      }
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function inspectEvidence(root, requestedPath, expected) {
  if (typeof requestedPath !== 'string' || requestedPath.length === 0) {
    return {
      path: requestedPath === '' ? '' : '[invalid path]',
      ok: false,
      code: 'invalid_path',
    };
  }

  if (requestedPath.includes('\0')) {
    return { path: '[invalid path]', ok: false, code: 'invalid_path' };
  }

  if (isAbsoluteAnywhere(requestedPath)) {
    return {
      path: '[absolute path omitted]',
      ok: false,
      code: 'outside',
    };
  }

  const candidate = path.resolve(root, requestedPath);
  if (!isWithin(root, candidate)) {
    return {
      path: '[outside path omitted]',
      ok: false,
      code: 'outside',
    };
  }

  const relativePath = path.relative(root, candidate).split(path.sep).join('/');
  const invalid = (code, extra = {}) => ({
    path: relativePath,
    ok: false,
    code,
    ...extra,
  });

  let realTarget;
  try {
    realTarget = fs.realpathSync.native(candidate);
  } catch (error) {
    return invalid(classifyFsError(error));
  }

  if (!isWithin(root, realTarget)) {
    return invalid('outside');
  }

  let before;
  try {
    before = fs.statSync(realTarget);
  } catch (error) {
    return invalid(classifyFsError(error));
  }

  if (!before.isFile()) {
    return invalid('not_file');
  }

  if (before.size === 0) {
    return invalid('empty', { bytes: 0 });
  }

  let sha256;
  try {
    sha256 = hashFileSync(realTarget);
  } catch (error) {
    return invalid(classifyFsError(error));
  }

  let after;
  try {
    after = fs.statSync(realTarget);
  } catch (error) {
    return invalid(classifyFsError(error));
  }

  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
    return invalid('changed', { bytes: after.size, sha256 });
  }

  if (
    expected &&
    typeof expected.sha256 === 'string' &&
    expected.sha256 !== sha256
  ) {
    return invalid('hash_mismatch', {
      bytes: after.size,
      sha256,
      expectedSha256: expected.sha256,
    });
  }

  if (
    expected &&
    Number.isFinite(expected.bytes) &&
    expected.bytes !== after.size
  ) {
    return invalid('size_mismatch', {
      bytes: after.size,
      sha256,
      expectedBytes: expected.bytes,
    });
  }

  return {
    path: relativePath,
    ok: true,
    bytes: after.size,
    sha256,
  };
}

function csvCell(value) {
  if (value === null || value === undefined) {
    return '';
  }

  let text;
  if (typeof value === 'string') {
    text = value;
  } else if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    text = String(value);
  } else {
    text = JSON.stringify(value);
  }

  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function serializeCsvRow(columns, record) {
  return columns
    .map((column) =>
      csvCell(Object.hasOwn(record, column) ? record[column] : undefined),
    )
    .join(',');
}

function serializeCsv(columns, records) {
  const lines = [columns.map((column) => csvCell(column)).join(',')];
  for (const record of records) {
    lines.push(serializeCsvRow(columns, record));
  }
  return `${lines.join('\n')}\n`;
}

function writeAtomic(filePath, content) {
  tempFileSequence += 1;
  const temporaryPath = `${filePath}.tmp-${process.pid}-${tempFileSequence}`;
  try {
    fs.writeFileSync(temporaryPath, content, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(temporaryPath);
    } catch {
    }
    throw error;
  }
}

function ensureEmptyFile(filePath) {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, '', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  }
}

function evaluateResult(record, root, expectedEvidence) {
  const offline = expectedEvidence !== undefined;
  const evidenceInput = offline ? expectedEvidence : record.evidence;
  const checks = [];
  const errors = [];
  const requestedStatus =
    typeof record.requestedStatus === 'string' &&
    VALID_STATUSES.has(record.requestedStatus)
      ? record.requestedStatus
      : record.status;

  if (requestedStatus === 'pass' && evidenceInput.length === 0) {
    errors.push('no_evidence');
  }

  for (const item of evidenceInput) {
    let check;
    if (offline) {
      const validShape =
        isRecord(item) &&
        typeof item.path === 'string' &&
        typeof item.ok === 'boolean';
      const validDigest =
        !validShape ||
        item.ok !== true ||
        (typeof item.sha256 === 'string' &&
          /^[a-f0-9]{64}$/.test(item.sha256) &&
          Number.isFinite(item.bytes));

      if (!validShape || !validDigest) {
        check = {
          path: '[invalid manifest]',
          ok: false,
          code: 'invalid_manifest',
        };
      } else if (item.ok === false && /^\[.+\]$/.test(item.path)) {
        check = {
          path: item.path,
          ok: false,
          code:
            typeof item.code === 'string' ? item.code : 'invalid_manifest',
        };
      } else {
        check = inspectEvidence(root, item.path, item);
      }
    } else {
      check = inspectEvidence(root, item);
    }

    checks.push(check);
    if (!check.ok) {
      errors.push(check.code);
    }
  }

  let status = requestedStatus;
  let reason =
    typeof record.reason === 'string' ? redactString(record.reason) : '';

  if (status === 'pass' && errors.length > 0) {
    status = 'unverified';
    const labels = [...new Set(errors)]
      .map((code) => EVIDENCE_ERROR_LABELS[code] || code)
      .join('、');
    reason = reason
      ? `${reason}；必需证据校验未通过：${labels}`
      : `必需证据校验未通过：${labels}`;
  }

  const evaluated = {
    id: record.id,
    status,
    reason,
    evidence: checks,
  };

  if (status !== requestedStatus) {
    evaluated.requestedStatus = requestedStatus;
  }
  if (errors.length > 0) {
    evaluated.evidenceErrors = [...new Set(errors)];
  }
  return evaluated;
}

function countResults(results) {
  const counts = {
    total: results.length,
    pass: 0,
    fail: 0,
    unverified: 0,
    skipped: 0,
  };
  for (const result of results) {
    counts[result.status] += 1;
  }
  return counts;
}

function deriveOverall(results) {
  if (results.length === 0) {
    return { status: 'unverified', reason: '尚无结果记录' };
  }

  const failed = results.filter((result) => result.status === 'fail');
  if (failed.length > 0) {
    return {
      status: 'fail',
      reason: `存在失败项：${failed.map((result) => result.id).join('、')}`,
    };
  }

  const unverified = results.filter(
    (result) => result.status === 'unverified',
  );
  if (unverified.length > 0) {
    return {
      status: 'unverified',
      reason: `存在未验证项：${unverified
        .map((result) => result.id)
        .join('、')}`,
    };
  }

  const passed = results.filter((result) => result.status === 'pass');
  if (passed.length === 0) {
    return { status: 'unverified', reason: '没有已记录的有效通过项' };
  }

  return {
    status: 'pass',
    reason: `已记录的有效项目均通过：${passed
      .map((result) => result.id)
      .join('、')}`,
  };
}

function markdownText(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replaceAll('|', '\\|');
}

function markdownCode(value) {
  return `\`${String(value ?? '')
    .replaceAll('`', '\\`')
    .replaceAll('|', '\\|')}\``;
}

function statusLabel(status) {
  const labels = {
    pass: '通过',
    fail: '失败',
    unverified: '未验证',
    skipped: '未选择',
  };
  return `${status}（${labels[status] || status}）`;
}

function renderReport(summary) {
  const evidenceChecks = summary.results.flatMap((result) => result.evidence);
  const validEvidence = evidenceChecks.filter((item) => item.ok).length;
  const invalidEvidence = evidenceChecks.length - validEvidence;
  const failedResults = summary.results.filter(
    (result) => result.status === 'fail',
  );
  const unverifiedResults = summary.results.filter(
    (result) => result.status === 'unverified',
  );

  const lines = [
    '# 双端语音测试报告',
    '',
    `- 运行编号：${markdownCode(summary.runId)}`,
    `- 场景：${markdownCode(summary.scenario ?? '未提供')}`,
    `- 目标：${markdownCode(
      summary.host == null
        ? (summary.scenario === 'local' ? '仅本机' : '未提供')
        : `${summary.host}:${summary.port ?? ''}`,
    )}`,
    `- 版本：${markdownCode(summary.commit ?? '未提供')}（工作区有改动：${
      summary.dirty === undefined ? '未提供' : summary.dirty ? '是' : '否'
    }）`,
    `- 开始时间：${markdownCode(summary.startedAt)}`,
    `- 结束时间：${markdownCode(summary.finishedAt)}`,
    `- 整体结论：${markdownCode(statusLabel(summary.status))}`,
    `- 结论说明：${markdownText(summary.reason)}`,
    `- 最靠前的异常项（按项目编号）：${
      summary.firstAnomaly
        ? `${markdownCode(summary.firstAnomaly.id)} ${markdownCode(
            statusLabel(summary.firstAnomaly.status),
          )} ${markdownText(summary.firstAnomaly.reason)}`
        : '无'
    }`,
    `- 统计：共 ${summary.counts.total} 项，通过 ${summary.counts.pass}，失败 ${summary.counts.fail}，未验证 ${summary.counts.unverified}，未选择 ${summary.counts.skipped}`,
    `- 证据校验：${validEvidence} 份有效，${invalidEvidence} 份无效`,
    '',
    '## 分项结果',
    '',
    '| 项目 | 状态 | 原因 | 证据 |',
    '| --- | --- | --- | --- |',
  ];

  if (summary.results.length === 0) {
    lines.push('| 无 | 未验证 | 尚无结果记录 | 无 |');
  } else {
    for (const result of summary.results) {
      const evidence =
        result.evidence.length === 0
          ? '无'
          : result.evidence
              .map((item) => {
                const pathText = markdownCode(item.path || '无路径');
                if (item.ok) {
                  return `${pathText}（${item.bytes} B，SHA-256 ${markdownCode(
                    item.sha256.slice(0, 12),
                  )}…）`;
                }
                return `${pathText}（无效：${markdownText(
                  item.code || 'unknown',
                )}）`;
              })
              .join('<br>');
      lines.push(
        `| ${markdownCode(result.id)} | ${markdownCode(
          statusLabel(result.status),
        )} | ${markdownText(result.reason || '未填写')} | ${evidence} |`,
      );
    }
  }

  if (summary.comparison?.length) {
    lines.push('', '## 远端接收对照', '', '单位为 dB。纯噪声列为相对关闭降噪的衰减，语音列为响度变化。纯零单列。', '',
      '| 轮次 | 样本 | 关闭 | 浏览器 | RNNoise |', '| --- | --- | --- | --- | --- |');
    for (const row of summary.comparison) {
      lines.push('| '+[row.round,row.sample,row.off,row.native,row.rnnoise].map(x=>markdownText(String(x ?? '缺测'))).join(' | ')+' |');
    }
  }
  lines.push('', '## 失败项', '');
  if (failedResults.length === 0) {
    lines.push('- 无');
  } else {
    for (const result of failedResults) {
      lines.push(
        `- ${markdownCode(result.id)}：${markdownText(
          result.reason || '未填写原因',
        )}`,
      );
    }
  }

  lines.push('', '## 未验证项', '');
  if (unverifiedResults.length === 0) {
    lines.push('- 无');
  } else {
    for (const result of unverifiedResults) {
      lines.push(
        `- ${markdownCode(result.id)}：${markdownText(
          result.reason || '未填写原因',
        )}`,
      );
    }
  }

  lines.push(
    '',
    '## 归档文件',
    '',
    `- 事件：${markdownCode(summary.events.file)}，${summary.events.count} 条`,
    `- 指标：${markdownCode(summary.metrics.file)}，${summary.metrics.count} 行${
      summary.metrics.columns.length > 0
        ? `，列：${summary.metrics.columns.map(markdownCode).join('、')}`
        : ''
    }`,
    `- 机器摘要：${markdownCode('summary.json')}`,
    `- 原始证据目录：${markdownCode('.')}`,
    '',
    '## 口径与局限',
    '',
    '- 方向、异常链路位置和人工结论应写入分项原因或事件；本模块只归档控制器提交的记录，不执行场景控制、离线音频分析或根因归因。',
    '- 资源指标中的 CPU 与进程内存在归因上仅代表当前 Node 进程，不能当成浏览器进程汇总或单个标签页占用；磁盘指标仅代表本轮证据所在卷。',
    '- 必需证据缺失、为空、越界或无法读取时，原本标记为通过的项目会降为未验证；所有结论均以校验后的状态为准。',
    '',
  );

  return lines.join('\n');
}

function normalizeResultInput(input) {
  if (!isRecord(input)) {
    throw new TypeError('result 参数必须是对象');
  }

  const { id, status, reason, evidence } = input;
  if (typeof id !== 'string' || !RESULT_ID_PATTERN.test(id)) {
    throw new TypeError('result.id 必须匹配 S01 格式');
  }
  if (typeof status !== 'string' || !VALID_STATUSES.has(status)) {
    throw new TypeError(
      'result.status 只能是 pass、fail、unverified 或 skipped',
    );
  }
  if (reason !== undefined && typeof reason !== 'string') {
    throw new TypeError('result.reason 必须是字符串');
  }
  if (evidence !== undefined && !Array.isArray(evidence)) {
    throw new TypeError('result.evidence 必须是字符串数组');
  }

  const evidencePaths = evidence ?? [];
  for (const item of evidencePaths) {
    if (typeof item !== 'string') {
      throw new TypeError('result.evidence 必须是字符串数组');
    }
  }

  return {
    id,
    status,
    reason: redactString(reason ?? ''),
    evidence: [...evidencePaths],
  };
}

export function createReport(dir, metadata) {
  const root = canonicalDirectory(dir);

  if (!isRecord(metadata)) {
    throw new TypeError('metadata 必须是对象');
  }
  if (typeof metadata.runId !== 'string' || metadata.runId.trim() === '') {
    throw new TypeError('metadata.runId 必须是非空字符串');
  }
  if (fs.realpathSync.native(dir) !== root) {
    throw new Error('dir 在初始化期间发生变化');
  }

  for (const file of REPORT_FILES) {
    if (fs.existsSync(path.join(root, file))) {
      throw new Error(`报告文件已存在，拒绝覆盖：${file}`);
    }
  }

  const eventsPath = path.join(root, 'events.jsonl');
  const metricsPath = path.join(root, 'metrics.csv');
  const summaryPath = path.join(root, 'summary.json');
  const reportPath = path.join(root, 'report.md');
  const startedAt = new Date().toISOString();
  const safeMetadata = redactJson(metadata);
  const results = new Map();
  const metricRecords = [];
  let metricColumns = [];
  let eventCount = 0;
  let finishedSummary = null;

  const assertOpen = () => {
    if (finishedSummary) {
      throw new Error('报告已结束，不能继续写入');
    }
  };

  return {
    event(data) {
      assertOpen();
      const safe = redactJson(data);
      const line = JSON.stringify(safe);
      fs.appendFileSync(eventsPath, `${line}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      eventCount += 1;
    },

    metric(data) {
      assertOpen();
      if (!isRecord(data) || Object.keys(data).length === 0) {
        throw new TypeError('metric 参数必须是非空对象');
      }

      const safe = redactJson(data);
      const incomingColumns = Object.keys(safe);
      const newColumns = incomingColumns.filter(
        (column) => !metricColumns.includes(column),
      );

      if (newColumns.length > 0) {
        const candidateColumns = [...metricColumns, ...newColumns];
        const candidateRecords = [...metricRecords, safe];
        writeAtomic(
          metricsPath,
          serializeCsv(candidateColumns, candidateRecords),
        );
        metricColumns = candidateColumns;
        metricRecords.push(safe);
        return;
      }

      const row = serializeCsvRow(metricColumns, safe);
      fs.appendFileSync(metricsPath, `${row}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      metricRecords.push(safe);
    },

    result(input) {
      assertOpen();
      const normalized = normalizeResultInput(input);
      results.set(normalized.id, normalized);
    },

    finish() {
      if (finishedSummary) {
        return finishedSummary;
      }

      ensureEmptyFile(eventsPath);
      ensureEmptyFile(metricsPath);

      const evaluatedResults = [...results.values()]
        .sort((left, right) => left.id.localeCompare(right.id))
        .map((record) => evaluateResult(record, root));
      const overall = deriveOverall(evaluatedResults);
      const finishedAt = new Date().toISOString();
      const firstAnomaly =
        evaluatedResults.find(
          (result) =>
            result.status === 'fail' || result.status === 'unverified',
        ) ?? null;

      const comparison = new Map();
      for (const record of metricRecords) {
        if (record.measurement !== 'remote' || !['off','native','rnnoise'].includes(record.mode)) continue;
        const key = record.round+'-'+record.sample;
        const row = comparison.get(key) ?? {round:record.round,sample:record.sample};
        const value = record.attenuationDb ?? record.loudnessChangeDb;
        row[record.mode] = record.zero ? '纯零' : Number.isFinite(value) ? value.toFixed(2) : '缺测';
        comparison.set(key,row);
      }
      const summary = {
        ...safeMetadata,
        comparison:[...comparison.values()],
        schemaVersion: SCHEMA_VERSION,
        runId: safeMetadata.runId,
        startedAt,
        finishedAt,
        status: overall.status,
        reason: overall.reason,
        counts: countResults(evaluatedResults),
        results: evaluatedResults,
        firstAnomaly: firstAnomaly
          ? {
              id: firstAnomaly.id,
              status: firstAnomaly.status,
              reason: firstAnomaly.reason,
            }
          : null,
        events: {
          file: 'events.jsonl',
          count: eventCount,
        },
        metrics: {
          file: 'metrics.csv',
          count: metricRecords.length,
          columns: [...metricColumns],
        },
        files: [...REPORT_FILES],
      };

      writeAtomic(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
      writeAtomic(reportPath, renderReport(summary));
      finishedSummary = summary;
      return summary;
    },
  };
}

export function verifyReport(dir) {
  const root = canonicalDirectory(dir);
  const summaryPath = path.join(root, 'summary.json');
  const checkedAt = new Date().toISOString();
  let recorded;

  try {
    recorded = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
  } catch (error) {
    return {
      schemaVersion: SCHEMA_VERSION,
      integrityOk: false,
      checkedAt,
      runId: null,
      recordedStatus: null,
      status: 'unverified',
      reason: 'summary.json 缺失或无法解析',
      counts: countResults([]),
      results: [],
      problems: [
        {
          code:
            error && error.code === 'ENOENT'
              ? 'summary_missing'
              : 'summary_invalid',
        },
      ],
    };
  }

  if (!isRecord(recorded) || !Array.isArray(recorded.results)) {
    return {
      schemaVersion: SCHEMA_VERSION,
      integrityOk: false,
      checkedAt,
      runId: isRecord(recorded) && typeof recorded.runId === 'string'
        ? redactString(recorded.runId)
        : null,
      recordedStatus:
        isRecord(recorded) && typeof recorded.status === 'string'
          ? recorded.status
          : null,
      status: 'unverified',
      reason: 'summary.json 结果清单无效',
      counts: countResults([]),
      results: [],
      problems: [{ code: 'summary_invalid' }],
    };
  }

  const manifestProblems = [];
  const evidenceProblems = [];
  const seenIds = new Set();
  const evaluatedResults = [];

  for (const raw of recorded.results) {
    const hasValidHeader =
      isRecord(raw) &&
      typeof raw.id === 'string' &&
      RESULT_ID_PATTERN.test(raw.id) &&
      typeof raw.status === 'string' &&
      VALID_STATUSES.has(raw.status) &&
      Array.isArray(raw.evidence) &&
      (raw.reason === undefined || typeof raw.reason === 'string');

    if (!hasValidHeader) {
      manifestProblems.push({
        code: 'invalid_result',
        id: isRecord(raw) && typeof raw.id === 'string' ? raw.id : null,
      });
      evaluatedResults.push({
        id: isRecord(raw) && typeof raw.id === 'string' ? raw.id : 'invalid',
        status: 'unverified',
        reason: '结果清单无效',
        evidence: [],
        evidenceErrors: ['invalid_manifest'],
      });
      continue;
    }

    if (seenIds.has(raw.id)) {
      manifestProblems.push({ code: 'duplicate_result', id: raw.id });
    }
    seenIds.add(raw.id);

    const checked = evaluateResult(
      {
        id: raw.id,
        status: raw.status,
        reason: raw.reason ?? '',
        evidence: [],
        requestedStatus: raw.requestedStatus,
      },
      root,
      raw.evidence,
    );
    evaluatedResults.push(checked);

    if (
      (raw.requestedStatus ?? raw.status) === 'pass' &&
      raw.evidence.length === 0
    ) {
      evidenceProblems.push({
        code: 'no_evidence',
        id: checked.id,
        path: null,
      });
    }

    for (const item of checked.evidence) {
      if (!item.ok) {
        evidenceProblems.push({
          code: item.code,
          id: checked.id,
          path: item.path,
        });
      }
    }
  }

  evaluatedResults.sort((left, right) => left.id.localeCompare(right.id));
  const overall = deriveOverall(evaluatedResults);
  if (recorded.status !== overall.status) {
    manifestProblems.push({
      code: 'status_mismatch',
      recorded: recorded.status ?? null,
      recomputed: overall.status,
    });
  }

  const problems = [...manifestProblems, ...evidenceProblems];
  return {
    schemaVersion: SCHEMA_VERSION,
    integrityOk: problems.length === 0,
    checkedAt,
    runId:
      typeof recorded.runId === 'string' ? redactString(recorded.runId) : null,
    recordedStatus:
      typeof recorded.status === 'string' ? recorded.status : null,
    status: overall.status,
    reason: overall.reason,
    counts: countResults(evaluatedResults),
    results: evaluatedResults,
    problems,
  };
}

export async function monitor(dir) {
  const root = canonicalDirectory(dir);
  const cpuStart = process.cpuUsage();
  const wallStart = process.hrtime.bigint();

  const [volumeStats] = await Promise.all([
    fsp.statfs(root),
    new Promise((resolve) => setTimeout(resolve, CPU_SAMPLE_MS)),
  ]);

  const cpuDelta = process.cpuUsage(cpuStart);
  const wallMicros = Number(process.hrtime.bigint() - wallStart) / 1000;
  const blockSize = Number(volumeStats.bsize);
  const availableBlocks = Number(volumeStats.bavail ?? volumeStats.bfree);
  const freeBytes = availableBlocks * blockSize;
  const totalBytes = Number(volumeStats.blocks) * blockSize;
  const memory = process.memoryUsage();
  const cpuCount =
    typeof os.availableParallelism === 'function'
      ? os.availableParallelism()
      : os.cpus().length;
  const processCpuPercent =
    wallMicros > 0
      ? ((cpuDelta.user + cpuDelta.system) / wallMicros) * 100
      : 0;

  return {
    measuredAt: new Date().toISOString(),
    freeBytes,
    totalBytes,
    processCpuPercent,
    processCpuUserMicros: cpuDelta.user,
    processCpuSystemMicros: cpuDelta.system,
    cpuCount,
    rssBytes: memory.rss,
    heapTotalBytes: memory.heapTotal,
    heapUsedBytes: memory.heapUsed,
    externalBytes: memory.external ?? 0,
    arrayBuffersBytes: memory.arrayBuffers ?? 0,
    systemFreeBytes: os.freemem(),
    systemTotalBytes: os.totalmem(),
    sampleWindowMs: wallMicros / 1000,
    attribution:
      '仅当前 Node 进程与运行证据所在磁盘卷，不含浏览器、WebView2 或其他进程，不能归因到单个标签页。',
  };
}
