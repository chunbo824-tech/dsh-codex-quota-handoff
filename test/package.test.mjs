import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(path.join(root, relative), 'utf8');
const pkg = JSON.parse(read('package.json'));

function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(path.join(root, dir))) {
    const relative = `${dir}/${name}`;
    const stat = statSync(path.join(root, relative));
    if (stat.isDirectory()) out.push(...filesUnder(relative)); else out.push(relative);
  }
  return out;
}

test('manifest is an MIT all-in-one DSH bundle with the bundled Advisor client and all declared files present', () => {
  assert.equal(pkg.name, 'dsh-codex-quota-handoff');
  assert.equal(pkg.version, '1.6.2');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.dsh.client.immediately, true);
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.4 || 0.4.0-rc.1');
  assert.ok(existsSync(path.join(root, 'LICENSE')));
  assert.match(read('LICENSE'), /^MIT License\r?\n/);
  for (const exported of Object.values(pkg.exports)) {
    const concrete = exported.includes('*') ? exported.replace('*', 'en') : exported;
    assert.ok(existsSync(path.join(root, concrete)), `missing export ${exported}`);
  }
  for (const entry of pkg.files) {
    const target = path.join(root, entry);
    assert.ok(existsSync(target), `files entry is missing: ${entry}`);
  }
  assert.match(read('cordis.patch.yml'), /id: codex-quota-handoff/);
  assert.match(read('cordis.patch.yml'), /name: dsh-codex-quota-handoff/);
  assert.match(read('client.js'), /^window\.__ModuleLoader__\.load\(\{\r?\n  id: 'dsh-codex-quota-handoff',/);
  assert.equal(JSON.parse(read('vendor/dsh-codex-advisor/package.json')).version, '0.15.0');
  assert.match(read('vendor/dsh-codex-advisor/PROVENANCE.md'), /9b800f6/);
});

test('both locales describe the delivered capability, not template copy', () => {
  for (const locale of ['en', 'zh']) {
    const meta = JSON.parse(read(`locale/${locale}.json`)).meta;
    assert.ok(meta.title && meta.description);
    assert.match(meta.description, locale === 'zh' ? /Codex|DSH/ : /Codex|DSH/);
    assert.match(meta.description, locale === 'zh' ? /手动模式/ : /manual mode/i);
    assert.match(meta.description, locale === 'zh' ? /自动模式/ : /automatic/i);
  }
});

test('the bundle is generic and does not embed the motivating project or machine identity', () => {
  const shipped = ['index.js', ...filesUnder('lib'), ...filesUnder('locale'), 'README.md', 'docs/DESIGN.md', 'cordis.patch.yml'];
  const text = shipped.map(read).join('\n');
  for (const forbidden of ['github-pc-agent', 'chunbo824@gmail.com', 'C:\\Users\\hp', 'D:\\评估\\2026-12-21\\github-pc-agent']) {
    assert.equal(text.includes(forbidden), false, `project-specific content leaked: ${forbidden}`);
  }
});

test('the quota listener stays local with a single DART process adapter', () => {
  const runtime = ['index.js', ...filesUnder('lib')].map(read).join('\n');
  const listener = ['index.js', ...filesUnder('lib')].filter((file) => file !== 'lib/dart-recovery.mjs').map(read).join('\n');
  for (const token of ['node:http', 'node:https', 'node:net', 'node:dgram', "from 'undici'", "from 'axios'", 'fetch(', 'spawn(', 'codex_ask(', 'codex_poll(']) {
    assert.equal(runtime.includes(token), false, `unexpected runtime capability: ${token}`);
  }
  assert.doesNotMatch(listener, /node:child_process/);
  assert.match(read('lib/dart-recovery.mjs'), /'-I', '-B', '-m', 'dart_core\.recovery_package'/);
  // It observes tools/post-execute and adds text; it does not call a model.
  assert.match(runtime, /tools\/post-execute/);
  assert.match(runtime, /QUOTA EXHAUSTED/);
});

test('README covers pain point, solution, plain usage, workspace safety, and acknowledgements before release', () => {
  const readme = read('README.md');
  for (const heading of ['痛点', '解决什么', '怎么用', '工作区', '致谢']) {
    assert.match(readme, new RegExp(heading));
  }
  assert.match(readme, /手动模式/);
  assert.match(readme, /自动模式/);
  assert.match(readme, /5 小时 01 分钟/);
  assert.match(readme, /请勿关闭 Codex 或 DSH/);
  assert.match(readme, /dsh-codex-advisor/);
  assert.match(readme, /DeepSeek Harness/);
  assert.match(readme, /MIT/);
});
