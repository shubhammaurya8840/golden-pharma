import { spawn } from 'node:child_process';

const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

const apiProc = spawn(process.execPath, ['backend/src/index.js'], { stdio: 'inherit' });
const viteProc = spawn(npmCmd, ['--workspace=frontend', 'run', 'dev'], { stdio: 'inherit', shell: isWin });

function shutdown() {
  if (!apiProc.killed) apiProc.kill();
  if (!viteProc.killed) viteProc.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
apiProc.on('exit', code => {
  if (code && !viteProc.killed) viteProc.kill();
});
viteProc.on('exit', code => {
  if (!apiProc.killed) apiProc.kill();
  process.exit(code ?? 0);
});
