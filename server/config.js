'use strict';
/**
 * 统一配置、局域网 IP 识别与自签名 HTTPS 证书管理
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');

const DEFAULTS = {
  port: 3000,
  httpsPort: 3443,
  iceServers: [
    { urls: ['stun:stun.miwifi.com:3478', 'stun:stun.qq.com:3478'] },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

function loadConfig() {
  const cfg = { ...DEFAULTS };
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      Object.assign(cfg, JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')));
    }
  } catch (e) {
    console.warn('config.json 解析失败，使用默认配置:', e.message);
  }
  if (process.env.PORT) cfg.port = Number(process.env.PORT);
  if (process.env.HTTPS_PORT) cfg.httpsPort = Number(process.env.HTTPS_PORT);
  return cfg;
}

function lanIPs() {
  const real = [];
  const other = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    const virtual = /vEthernet|WSL|Docker|VMware|VirtualBox|Clash|Mihomo|Meta|Loopback|Tailscale|ZeroTier/i.test(name);
    for (const i of list || []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const isFakeIp = i.address.startsWith('198.18.') || i.address.startsWith('169.254.');
      if (virtual || isFakeIp) other.push(i.address);
      else real.push(i.address);
    }
  }
  return real.length ? real : other;
}

function loadOrCreateCert() {
  const dir = path.join(ROOT, 'certs');
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  }
  const selfsigned = require('selfsigned');
  const altNames = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }];
  for (const ip of lanIPs()) altNames.push({ type: 7, ip });
  const pems = selfsigned.generate([{ name: 'commonName', value: 'hupai.local' }], {
    days: 3650,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames }],
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(keyPath, pems.private);
  fs.writeFileSync(certPath, pems.cert);
  return { key: pems.private, cert: pems.cert };
}

module.exports = { ROOT, loadConfig, lanIPs, loadOrCreateCert };
