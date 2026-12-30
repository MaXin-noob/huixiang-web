/// <reference types="vite/client" />

// 构建时由 vite.config.ts 注入的 Git 提交短号，拿不到时为空串。
declare const __WEB_COMMIT__: string;

// 项目未安装 @types/node，这里只声明 vite.config.ts 用到的最小接口。
declare module 'node:child_process' {
  interface ExecFileSyncOptions {
    cwd?: string;
    encoding?: 'utf8';
    stdio?: Array<'ignore' | 'pipe' | 'inherit'> | 'pipe' | 'ignore' | 'inherit';
  }
  export function execFileSync(
    file: string,
    args: readonly string[],
    options?: ExecFileSyncOptions,
  ): string;
}
