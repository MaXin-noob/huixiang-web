import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('./host/VoiceHost.csproj', import.meta.url));
const executable = fileURLToPath(new URL('./host/bin/Release/net8.0-windows/VoiceHost.exe', import.meta.url));
let built = false;

export function voiceHostPath() {
  if (process.platform !== 'win32') throw new Error('仅支持 Windows');
  if (!built) {
    execFileSync('dotnet', ['build', project, '-c', 'Release', '--nologo', '-v', 'quiet'], {
      windowsHide: true, encoding: 'utf8', timeout: 120_000,
    });
    built = true;
  }
  return executable;
}
