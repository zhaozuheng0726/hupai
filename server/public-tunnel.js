'use strict';
/**
 * 唬牌 · 一键公网穿透启动器（自动多通道容灾）
 *  1. 优先尝试 Cloudflare Quick Tunnel（HTTPS + WebSocket）
 *  2. 若遇限流（如代理共享 IP 429），自动切换 localhost.run（SSH 免密 HTTPS 隧道）
 *  3. 若仍失败，自动切换 Pinggy（443 端口 SSH 免密 HTTPS 隧道）
 *  - 若本地 3000 端口已在运行唬牌服务器，直接复用；否则自动启动
 */
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const LOCAL_BIN = path.join(ROOT, 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
const cfBin = fs.existsSync(LOCAL_BIN) ? LOCAL_BIN : 'cloudflared';
const port = Number(process.env.PORT) || 3000;

function checkLocalServer() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/info`, { timeout: 1000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

let activeChild = null;
function cleanup() {
  if (activeChild) {
    try { activeChild.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(0);
}
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

function tryTunnel({ name, cmd, args, urlRe, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    console.log(`  🌐 正在尝试通道：${name} ...`);
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    activeChild = child;
    let settled = false;
    let errBuf = '';

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch (e) { /* ignore */ }
      reject(new Error(`${name} 连接超时`));
    }, timeoutMs);

    function onChunk(chunk) {
      const txt = chunk.toString('utf8');
      if (settled) return;
      const m = txt.match(urlRe);
      if (m) {
        settled = true;
        clearTimeout(timer);
        resolve({ url: m[0], child, name });
        return;
      }
      if (/429|error|failed|refused|denied|unable/i.test(txt)) {
        errBuf += txt.trim() + ' ';
      }
    }

    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`${name} 退出 (${code}) ${errBuf.slice(0, 120)}`.trim()));
      } else {
        console.log(`\n  ⚠️ 公网隧道（${name}）已断开，如需继续联机请重新运行 start-public.bat。`);
      }
    });
  });
}

(async () => {
  let srv = null;
  const alreadyUp = await checkLocalServer();
  if (alreadyUp) {
    console.log('');
    console.log(`  ℹ️  检测到本地端口 ${port} 已在运行唬牌服务器，直接为其开启公网穿透...`);
  } else {
    srv = require('./server');
  }
  console.log('');

  const providers = [
    {
      name: 'Cloudflare Tunnel',
      cmd: cfBin,
      args: ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${port}`],
      urlRe: /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i,
      timeoutMs: 12000,
    },
    {
      name: 'localhost.run (SSH HTTPS)',
      cmd: 'ssh',
      args: [
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'UserKnownHostsFile=NUL',
        '-o', 'ServerAliveInterval=30',
        '-o', 'ConnectTimeout=10',
        '-R', `80:127.0.0.1:${port}`,
        'nokey@localhost.run',
      ],
      urlRe: /https:\/\/[a-z0-9-]+\.lhr\.life/i,
      timeoutMs: 15000,
    },
    {
      name: 'Pinggy (443端口 SSH HTTPS)',
      cmd: 'ssh',
      args: [
        '-p', '443',
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'UserKnownHostsFile=NUL',
        '-o', 'ServerAliveInterval=30',
        '-o', 'ConnectTimeout=10',
        '-R', `0:127.0.0.1:${port}`,
        'a.pinggy.io',
      ],
      urlRe: /https:\/\/[a-z0-9.-]+\.pinggy\.link/i,
      timeoutMs: 15000,
    },
  ];

  let result = null;
  for (const p of providers) {
    try {
      result = await tryTunnel(p);
      break;
    } catch (e) {
      console.log(`  ↪️  ${p.name} 不可用（${e.message}），切换下一通道...`);
    }
  }

  if (!result) {
    console.error('\n  ❌ 所有临时公网通道均连接失败，请检查网络连接或稍后重试。');
    process.exit(1);
  }

  if (srv && srv.setPublicUrl) srv.setPublicUrl(result.url);
  console.log('');
  console.log('  =====================================================');
  console.log(`  ✅ 公网穿透已就绪！（通道：${result.name}）`);
  console.log(`  🔗 公网链接: ${result.url}`);
  console.log('  🎙️ 自带正规 HTTPS 证书，外地朋友打开即可畅玩 + 语音');
  if (srv) console.log('  💡 房间里点击“邀请”按钮也会自动复制此公网链接');
  else console.log('  💡 直接把上面这个链接发给朋友，输入房间号即可加入');
  console.log('  ⚠️ 关闭本窗口后链接会失效；下次启动会生成新链接');
  console.log('  =====================================================');
  console.log('');
})();
