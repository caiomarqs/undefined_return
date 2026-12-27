import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** WebGL por software, igual em qualquer máquina, para as capturas serem comparáveis. */
const GPU_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

/** Navegador do Playwright; se a revisão certa não estiver instalada, usa o mais novo em cache. */
function chromiumPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const cache = join(homedir(), '.cache/ms-playwright');
  if (!existsSync(cache)) return undefined;
  return readdirSync(cache)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    .flatMap((name) => ['chrome-linux64/chrome', 'chrome-linux/chrome'].map((end) => join(cache, name, end)))
    .find((path) => existsSync(path));
}

/** Em máquinas sem as bibliotecas do sistema, usa as que estiverem em cache. */
export function launchOptions() {
  const root = join(homedir(), '.cache/ms-chromium-deps/root');
  const libs = ['usr/lib', 'lib'].map((folder) => join(root, folder, 'x86_64-linux-gnu')).join(':');
  const env = existsSync(root) ? { ...process.env, LD_LIBRARY_PATH: libs } : process.env;
  return { executablePath: chromiumPath(), args: GPU_ARGS, env };
}

/** Porta própria de cada pasta, para agentes em paralelo não se atropelarem. */
export function portFor(folder) {
  let h = 0;
  for (const c of folder) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return 20000 + (h % 10000) * 2;
}
