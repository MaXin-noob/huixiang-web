import { execFileSync } from 'node:child_process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 构建时注入当前 Git 提交短号；正式发布前递增 package.json 的 version，
// 设置页同时展示语义版本和实际构建提交。
type ProcessLike = {
  env?: Record<string, string | undefined>;
  cwd?: () => string;
};

function resolveBuildCommit(): string {
  const proc = (globalThis as { process?: ProcessLike }).process;
  const env = proc?.env ?? {};
  const fromEnv = [
    env.GITHUB_SHA,
    env.CI_COMMIT_SHA,
    env.TCB_COMMIT_SHA,
    env.VERCEL_GIT_COMMIT_SHA,
  ].find((value) => typeof value === 'string' && /^[0-9a-f]{7,40}$/i.test(value));
  if (fromEnv) return fromEnv.slice(0, 7).toLowerCase();

  try {
    const sha = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], {
      cwd: proc?.cwd?.(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^[0-9a-f]{7,40}$/i.test(sha) ? sha.toLowerCase() : '';
  } catch {
    // 没有 Git 信息（例如源码压缩包构建）时不阻塞构建，页面只显示 package.json 版本。
    return '';
  }
}

const buildCommit = resolveBuildCommit();

// 开发时前端跑 5173，网关卡跑 8080。`/ws` 反代过去而不是直连，是为了让页面和网关同源——
// 网关的 Origin 校验按主机名判断同源，Host 头保持不变（不设 changeOrigin）才能对上。
// 网关地址。换个端口改这里。
const target = '127.0.0.1:8080';

export default defineConfig({
  define: {
    __WEB_COMMIT__: JSON.stringify(buildCommit),
  },
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/ws': { target: `ws://${target}`, ws: true },
      '/healthz': { target: `http://${target}` },
      '/auth': { target: `http://${target}` },
      // 文件的字节是 HTTP，不走 /ws：dev 下不代理就会打到 vite 自己，拿回一个 index.html
      '/files': { target: `http://${target}` },
      // 会话横幅同理（ts3image 的那种要网关去下载再给出来）
      '/server-banner': { target: `http://${target}` },
      // 成员头像和账号头像上传：头像走 HTTP，登录口令/账号消息仍走 /ws
      '/avatar': { target: `http://${target}` },
      '/account': { target: `http://${target}` },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
