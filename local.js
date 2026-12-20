// Mac の中だけで動く文字起こし（回数制限・料金なし）
// - LivePreview: 途中表示用。macOS 26 以降の内蔵音声認識（速いが専門用語に弱い）
// - LocalWhisper: 最終結果の予備。mlx-whisper（Apple Silicon のみ・別途インストールが必要）
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

// 1行送って1行受け取る常駐プロセス
class LineProcess {
  constructor(log) {
    this.log = log;
    this.proc = null;
    this.waiting = null;
    this.chain = Promise.resolve();
  }

  spawn(bin, args, onReady, onGone) {
    const p = cp.spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = p;
    readline.createInterface({ input: p.stdout }).on('line', (line) => {
      if (this.proc !== p) return;
      if (onReady(line)) return;
      const w = this.waiting;
      this.waiting = null;
      if (w) w.resolve(line);
    });
    p.stderr.on('data', () => {});
    p.stdin.on('error', () => {});
    let gone = false;
    const end = (why) => {
      if (gone) return;
      gone = true;
      if (this.proc === p) {
        this.proc = null;
        const w = this.waiting;
        this.waiting = null;
        if (w) w.reject(new Error(why));
      }
      onGone(why);
    };
    p.on('error', (e) => end(e.message));
    p.on('exit', (code, signal) => end(`終了しました code=${code} signal=${signal}`));
  }

  // 前の応答を待ってから次を送る。時間切れのときは応答がずれないようプロセスごと止める
  ask(line, ms) {
    const run = () =>
      new Promise((resolve, reject) => {
        if (!this.proc) return reject(new Error('起動していません'));
        const timer = setTimeout(() => {
          this.waiting = null;
          this.kill();
          reject(new Error('時間内に終わりませんでした'));
        }, ms);
        const done = (f) => (v) => {
          clearTimeout(timer);
          f(v);
        };
        this.waiting = { resolve: done(resolve), reject: done(reject) };
        this.proc.stdin.write(line + '\n');
      });
    const r = this.chain.then(run, run);
    this.chain = r.catch(() => {});
    return r;
  }

  kill() {
    const p = this.proc;
    this.proc = null;
    const w = this.waiting;
    this.waiting = null;
    if (w) w.reject(new Error('止めました'));
    if (p) p.kill();
  }
}

class LivePreview extends LineProcess {
  constructor(log, dir, vocabulary) {
    super(log);
    this.bin = path.join(dir, 'livehelper');
    this.vocabulary = vocabulary;
    this.ready = false;
    this.unavailable = parseInt(os.release(), 10) < 25; // Darwin 25 = macOS 26
    this.failures = 0;
  }

  start() {
    if (this.unavailable || this.proc) return;
    this.ready = false;
    this.spawn(
      this.bin,
      [this.vocabulary()],
      (line) => {
        if (line === 'ready') {
          this.ready = true;
          return true;
        }
        if (line.startsWith('unavailable')) {
          this.unavailable = true;
          this.log(`[preview] ${line.slice(12)}`);
          return true;
        }
        return false;
      },
      (why) => {
        this.ready = false;
        if (this.unavailable) return;
        this.log(`[preview] 内蔵の音声認識: ${why}`);
        if (++this.failures >= 3) this.unavailable = true; // 何度も落ちるなら途中表示をあきらめる
      }
    );
  }

  async transcribe(file) {
    this.start();
    if (!this.ready) return '';
    const line = await this.ask(file, 10000);
    if (line.startsWith('err ')) throw new Error(line.slice(4));
    this.failures = 0;
    return Buffer.from(line.slice(5), 'base64').toString('utf8').trim();
  }

  restart() {
    this.kill();
    this.start();
  }
}

const MODEL = 'mlx-community/whisper-large-v3-turbo';
const IDLE_MS = 10 * 60 * 1000; // 使わなければメモリ（約1.6GB）を返す

// mlx_whisper コマンドの1行目から、それが入っている Python を見つける
function findPython() {
  const dirs = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  for (const d of dirs) {
    try {
      const m = fs.readFileSync(path.join(d, 'mlx_whisper'), 'utf8').match(/^#!(\S+)/);
      if (m && fs.existsSync(m[1])) return m[1];
    } catch {}
  }
  return null;
}

function findModel() {
  const root = path.join(os.homedir(), '.cache/huggingface/hub', 'models--' + MODEL.replace('/', '--'), 'snapshots');
  try {
    for (const d of fs.readdirSync(root)) {
      const dir = path.join(root, d);
      const has = (f) => fs.existsSync(path.join(dir, f)); // ダウンロード途中のものは使わない
      if (has('config.json') && (has('weights.safetensors') || has('weights.npz') || has('model.safetensors'))) return dir;
    }
  } catch {}
  return null;
}

class LocalWhisper extends LineProcess {
  constructor(log, dir) {
    super(log);
    this.script = path.join(dir, 'local_whisper.py');
    this.idle = null;
  }

  status() {
    if (process.arch !== 'arm64') return 'unsupported';
    if (!findPython()) return 'no-tool';
    return findModel() ? 'ok' : 'no-model';
  }

  available() {
    return this.status() === 'ok';
  }

  // 先に読み込んでおく（読み込み中に送ったものは、終わりしだい処理される）
  start() {
    this.touch();
    if (this.proc) return;
    this.spawn(
      findPython(),
      [this.script, findModel()],
      (line) => line.includes('"ready"'),
      (why) => this.log(`[local] Mac 内の Whisper: ${why}`)
    );
  }

  touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.kill(), IDLE_MS);
    if (this.idle.unref) this.idle.unref();
  }

  async transcribe(file, prompt) {
    this.start();
    const r = JSON.parse(await this.ask(JSON.stringify({ file, prompt }), 120000));
    this.touch();
    if (r.error) throw new Error(r.error);
    return r.text;
  }

  download() {
    return new Promise((resolve, reject) => {
      const code = 'import sys; from huggingface_hub import snapshot_download; snapshot_download(sys.argv[1])';
      const p = cp.spawn(findPython(), ['-c', code, MODEL], { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => (err = (err + d).slice(-500)));
      p.on('error', reject);
      p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(err.trim() || `code=${c}`))));
    });
  }
}

module.exports = { LivePreview, LocalWhisper };
